use std::sync::Arc;

use tauri::{AppHandle, Emitter, State};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use tracing::warn;

use crate::auth;
use crate::db::migrations::DEFAULT_LABEL_BOARD_ID;
use crate::db::queries;
use crate::error::AppResult;
use crate::models::{
    BoardFilter, BoardSnapshot, Issue, IssueLabel, ProjectV2Summary, Repository, SyncConfig,
    SyncReport,
};
use crate::sync::labels::resolve_column_for_labels;
use crate::AppState;

#[tauri::command]
pub async fn get_board_snapshot(
    state: State<'_, AppState>,
    filter: BoardFilter,
) -> AppResult<BoardSnapshot> {
    let _session = auth::SESSION.read().await;
    let db = state.db.clone();
    let sync_status = state.sync.current_status();
    tokio::task::spawn_blocking(move || {
        db.with_conn(|conn| {
            let username = queries::get_setting(conn, "auth_state_meta")?
                .and_then(|raw| serde_json::from_str::<crate::models::AuthState>(&raw).ok())
                .and_then(|a| a.username);
            queries::get_board_snapshot(conn, &filter, sync_status, username)
        })
    })
    .await
    .map_err(|e| crate::error::AppError::Internal(e.to_string()))?
}

#[tauri::command]
pub async fn list_available_repos(state: State<'_, AppState>) -> AppResult<Vec<Repository>> {
    let _session = auth::SESSION.read().await;
    if let Some(token) = auth::get_token()? {
        match state.github.list_user_repos(&token).await {
            Ok(remote_repos) => {
                state
                    .db
                    .with_conn(|conn| queries::upsert_repositories_batch(conn, &remote_repos))?;
                return state
                    .db
                    .with_conn(|conn| queries::list_repositories(conn, true));
            }
            Err(err) => {
                warn!("Failed to fetch live repos from GitHub, falling back to cache: {err}");
            }
        }
    }

    state
        .db
        .with_conn(|conn| queries::list_repositories(conn, true))
}

#[tauri::command]
pub async fn list_available_projects(
    state: State<'_, AppState>,
) -> AppResult<Vec<ProjectV2Summary>> {
    let _session = auth::SESSION.read().await;
    if let Some(token) = auth::get_token()? {
        match state.github.fetch_viewer_projects(&token).await {
            Ok(remote_projects) => {
                let config = state.db.with_conn(queries::load_sync_config)?;
                state.db.with_conn(|conn| {
                    for mut proj in remote_projects {
                        proj.is_active =
                            config.active_project_id.as_deref() == Some(proj.id.as_str());
                        queries::upsert_project(conn, &proj)?;
                    }
                    Ok(())
                })?;
                return state.db.with_conn(queries::list_projects);
            }
            Err(err) => {
                warn!("Failed to fetch live Projects v2 from GitHub, falling back to cache: {err}");
            }
        }
    }

    state.db.with_conn(queries::list_projects)
}

#[tauri::command]
pub async fn set_sync_config(
    app: AppHandle,
    state: State<'_, AppState>,
    config: SyncConfig,
) -> AppResult<()> {
    let _session = auth::SESSION.read().await;
    let _cycle = state.sync.acquire_cycle_lock().await;
    state
        .db
        .transaction(|conn| queries::save_sync_config(conn, &config))?;
    state.sync.nudge();
    let _ = app.emit("board:updated", ());
    Ok(())
}

#[tauri::command]
pub async fn trigger_manual_sync(
    app: AppHandle,
    state: State<'_, AppState>,
) -> AppResult<SyncReport> {
    let _session = auth::SESSION.read().await;
    state.sync.run_sync_cycle(Some(&app)).await
}

#[tauri::command]
pub async fn get_recently_closed_issues(
    state: State<'_, AppState>,
    repo_ids: Vec<String>,
    limit: u32,
) -> AppResult<Vec<Issue>> {
    let _session = auth::SESSION.read().await;
    const MAX_REPOS: usize = 15;
    let clamped_limit = limit.clamp(1, 100) as usize;

    let (target_repos, columns) = state.db.with_conn(|conn| {
        let sync_config = queries::load_sync_config(conn)?;
        if sync_config.tracking_paused() {
            return Ok((Vec::new(), Vec::new()));
        }
        let board_id = queries::active_board_id(&sync_config);
        let mut cols = queries::list_columns_for_board(conn, board_id)?;
        if cols.is_empty() && board_id != DEFAULT_LABEL_BOARD_ID {
            cols = queries::list_columns_for_board(conn, DEFAULT_LABEL_BOARD_ID)?;
        }

        let repos: Vec<Repository> = if !repo_ids.is_empty() {
            queries::list_repositories(conn, true)?
                .into_iter()
                .filter(|r| repo_ids.contains(&r.id))
                .take(MAX_REPOS)
                .collect()
        } else {
            let visible = queries::list_repositories(conn, false)?;
            let tracked_filter = &sync_config.tracked_repo_ids;
            visible
                .into_iter()
                .filter(|r| tracked_filter.is_empty() || tracked_filter.contains(&r.id))
                .take(MAX_REPOS)
                .collect()
        };

        Ok((repos, cols))
    })?;

    if target_repos.is_empty() {
        return Ok(Vec::new());
    }

    let target_repo_ids: Vec<String> = target_repos.iter().map(|r| r.id.clone()).collect();

    if let Some(token) = auth::get_token()? {
        let sem = Arc::new(Semaphore::new(8));
        let cols_arc = Arc::new(columns);
        let mut set: JoinSet<Vec<Issue>> = JoinSet::new();

        for repo in target_repos {
            let github = state.github.clone();
            let token = token.clone();
            let cols = cols_arc.clone();
            let permit_sem = sem.clone();

            set.spawn(async move {
                let Ok(_permit) = permit_sem.acquire_owned().await else {
                    return Vec::new();
                };
                match github
                    .fetch_repo_closed_issues(&token, &repo.full_name, 20)
                    .await
                {
                    Ok(rest_issues) => rest_issues
                        .into_iter()
                        .map(|rest_issue| {
                            let domain_labels: Vec<IssueLabel> = rest_issue
                                .labels
                                .iter()
                                .map(|l| IssueLabel {
                                    name: l.name.clone(),
                                    color: l.color.clone(),
                                    description: l.description.clone(),
                                })
                                .collect();
                            let col_id = resolve_column_for_labels(&domain_labels, &cols);
                            rest_issue.into_domain(&repo.id, &repo.full_name, col_id)
                        })
                        .collect(),
                    Err(err) => {
                        warn!("Skipping closed issues fetch for {}: {err}", repo.full_name);
                        Vec::new()
                    }
                }
            });
        }

        let mut fetched_closed = Vec::new();
        while let Some(joined) = set.join_next().await {
            if let Ok(batch) = joined {
                fetched_closed.extend(batch);
            }
        }

        if !fetched_closed.is_empty() {
            state
                .db
                .with_conn(|conn| queries::upsert_issues_batch(conn, &fetched_closed))?;
        }
    }

    state.db.with_conn(|conn| {
        queries::list_closed_issues_for_repos(conn, &target_repo_ids, clamped_limit)
    })
}

#[tauri::command]
pub async fn get_hidden_issues(state: State<'_, AppState>) -> AppResult<Vec<Issue>> {
    let _session = auth::SESSION.read().await;
    state.db.with_conn(queries::list_hidden_issues)
}
