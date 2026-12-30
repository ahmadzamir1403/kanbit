use chrono::Utc;
use tauri::{AppHandle, Emitter, State};
use tracing::warn;
use uuid::Uuid;

use crate::auth;
use crate::db::{outbox, queries};
use crate::error::{AppError, AppResult};
use crate::models::{
    AddCommentPayload, CreateIssueInput, CreateIssuePayload, Issue, IssueComment, IssueDetail,
    IssuePatch, MoveStatusPayload, UserRef,
};
use crate::AppState;

fn complete_comment_count(comments: &[IssueComment]) -> Option<u32> {
    Some(comments.len() as u32)
}

/// Creates the destination copy for a cross-owner transfer. GitHub returns 422 when assignees
/// or labels are invalid in the destination, so retry with progressively fewer optional fields.
async fn create_cross_owner_copy(
    github: &crate::github::GitHubClient,
    token: &str,
    target_full_name: &str,
    title: &str,
    body: &str,
    labels: &[String],
    assignees: &[String],
) -> AppResult<crate::github::rest::RestIssue> {
    let mut labels = labels.to_vec();
    let mut assignees = assignees.to_vec();
    loop {
        match github
            .create_issue(token, target_full_name, title, body, &labels, &assignees)
            .await
        {
            Ok(created) => return Ok(created),
            Err(AppError::GitHubApi { status: 422, .. }) if !assignees.is_empty() => {
                warn!(
                    "Retrying cross-owner issue creation in {target_full_name} without assignees"
                );
                assignees.clear();
            }
            Err(AppError::GitHubApi { status: 422, .. }) if !labels.is_empty() => {
                warn!("Retrying cross-owner issue creation in {target_full_name} without labels");
                labels.clear();
            }
            Err(err) => return Err(err),
        }
    }
}

#[tauri::command]
pub async fn get_issue_detail(
    app: AppHandle,
    state: State<'_, AppState>,
    issue_id: String,
) -> AppResult<IssueDetail> {
    let _session = auth::SESSION.read().await;
    let mut detail = state
        .db
        .with_conn(|conn| queries::get_issue_detail(conn, &issue_id))?;

    let mut read_state_changed = state
        .db
        .with_conn(|conn| queries::mark_issue_comments_read(conn, &issue_id, None))
        .unwrap_or(false);

    // Lazily enrich comments, sub-issues, and linked PRs from GitHub when authenticated.
    if detail.issue.number > 0 {
        if let Ok(Some(token)) = auth::get_token() {
            let full_name = detail.issue.repo_full_name.clone();
            let number = detail.issue.number;

            if let Ok(remote_comments) = state
                .github
                .fetch_issue_comments(&token, &full_name, number)
                .await
            {
                let _ = state.db.with_conn(|conn| {
                    read_state_changed |=
                        queries::sync_full_remote_comments(conn, &issue_id, &remote_comments)?;
                    let local_count = queries::get_issue_by_id(conn, &issue_id)
                        .map(|i| i.comments_count)
                        .unwrap_or(remote_comments.len() as u32);
                    read_state_changed |=
                        queries::mark_issue_comments_read(conn, &issue_id, Some(local_count))?;
                    Ok(())
                });
                if let Ok(refreshed_issue) = state
                    .db
                    .with_conn(|conn| queries::get_issue_by_id(conn, &issue_id))
                {
                    detail.issue.comments_count = refreshed_issue.comments_count;
                }
                detail.comments = state
                    .db
                    .with_conn(|conn| queries::list_issue_comments(conn, &issue_id))?;
            }

            if let Some((owner, repo_name)) = full_name.split_once('/') {
                match state
                    .github
                    .fetch_issue_relations(&token, owner, repo_name, number)
                    .await
                {
                    Ok((sub_issues, linked_prs)) => {
                        if !sub_issues.is_empty() {
                            detail.issue.sub_issues = sub_issues;
                        }
                        if detail.issue.linked_prs != linked_prs {
                            detail.issue.linked_prs = linked_prs;
                            let _ = state.db.with_conn(|conn| {
                                queries::update_issue_linked_prs(
                                    conn,
                                    &issue_id,
                                    &detail.issue.linked_prs,
                                )
                            });
                        }
                    }
                    Err(err) => {
                        warn!("Lazy issue relation enrichment skipped for {full_name}#{number}: {err}");
                    }
                }
            }
        }
    }

    detail.issue.new_comments_count = 0;
    detail.issue.has_new_comments = false;
    if read_state_changed {
        let _ = app.emit("board:updated", ());
    }

    Ok(detail)
}

#[tauri::command]
pub async fn move_issue_column(
    app: AppHandle,
    state: State<'_, AppState>,
    issue_id: String,
    target_column_id: String,
) -> AppResult<()> {
    let _session = auth::SESSION.read().await;
    state.db.transaction(|conn| {
        let (previous_column_id, previous_labels) =
            queries::move_issue_column(conn, &issue_id, &target_column_id)?;
        outbox::enqueue(
            conn,
            outbox::ACTION_MOVE_STATUS,
            &MoveStatusPayload {
                issue_id: issue_id.clone(),
                previous_column_id,
                previous_labels: Some(previous_labels),
                target_column_id: target_column_id.clone(),
            },
        )?;
        Ok(())
    })?;

    state.sync.nudge();
    let _ = app.emit("board:updated", ());
    Ok(())
}

#[tauri::command]
pub async fn pin_issue(
    app: AppHandle,
    state: State<'_, AppState>,
    issue_id: String,
) -> AppResult<()> {
    let _session = auth::SESSION.read().await;
    state
        .db
        .with_conn(|conn| queries::pin_issue(conn, &issue_id))?;
    let _ = app.emit("board:updated", ());
    Ok(())
}

#[tauri::command]
pub async fn unpin_issue(
    app: AppHandle,
    state: State<'_, AppState>,
    issue_id: String,
) -> AppResult<()> {
    let _session = auth::SESSION.read().await;
    state
        .db
        .with_conn(|conn| queries::unpin_issue(conn, &issue_id))?;
    let _ = app.emit("board:updated", ());
    Ok(())
}

#[tauri::command]
pub async fn hide_issue(
    app: AppHandle,
    state: State<'_, AppState>,
    issue_id: String,
) -> AppResult<()> {
    let _session = auth::SESSION.read().await;
    state
        .db
        .with_conn(|conn| queries::hide_issue(conn, &issue_id))?;
    let _ = app.emit("board:updated", ());
    Ok(())
}

#[tauri::command]
pub async fn unhide_issue(
    app: AppHandle,
    state: State<'_, AppState>,
    issue_id: String,
) -> AppResult<()> {
    let _session = auth::SESSION.read().await;
    state
        .db
        .with_conn(|conn| queries::unhide_issue(conn, &issue_id))?;
    let _ = app.emit("board:updated", ());
    Ok(())
}

#[tauri::command]
pub async fn mark_issue_comments_read(
    app: AppHandle,
    state: State<'_, AppState>,
    issue_id: String,
) -> AppResult<()> {
    let _session = auth::SESSION.read().await;
    let changed = state
        .db
        .with_conn(|conn| queries::mark_issue_comments_read(conn, &issue_id, None))?;
    if changed {
        let _ = app.emit("board:updated", ());
    }
    Ok(())
}

#[tauri::command]
pub async fn create_issue(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CreateIssueInput,
) -> AppResult<Issue> {
    let _session = auth::SESSION.read().await;
    let author = auth::auth_status(&state.db, &state.github)
        .await
        .ok()
        .and_then(|a| a.username);

    let created = state.db.transaction(|conn| {
        let local_issue = queries::create_issue_local(conn, &input, author.as_deref())?;
        outbox::enqueue(
            conn,
            outbox::ACTION_CREATE_ISSUE,
            &CreateIssuePayload {
                local_issue_id: local_issue.id.clone(),
                repo_id: local_issue.repo_id.clone(),
                repo_full_name: local_issue.repo_full_name.clone(),
                title: local_issue.title.clone(),
                body: local_issue.body.clone(),
                column_id: local_issue.column_id.clone(),
                labels: input.labels.clone(),
                assignees: input.assignees.clone(),
            },
        )?;
        Ok(local_issue)
    })?;

    state.sync.nudge();
    let _ = app.emit("board:updated", ());
    Ok(created)
}

#[tauri::command]
pub async fn update_issue(
    app: AppHandle,
    state: State<'_, AppState>,
    issue_id: String,
    patch: IssuePatch,
) -> AppResult<Issue> {
    let _session = auth::SESSION.read().await;
    let updated = state.db.transaction(|conn| {
        let (issue, rollback_payload) = queries::update_issue_local(conn, &issue_id, &patch)?;
        outbox::enqueue(conn, outbox::ACTION_UPDATE_ISSUE, &rollback_payload)?;
        Ok(issue)
    })?;

    state.sync.nudge();
    let _ = app.emit("board:updated", ());
    Ok(updated)
}

#[tauri::command]
pub async fn add_issue_comment(
    app: AppHandle,
    state: State<'_, AppState>,
    issue_id: String,
    body: String,
) -> AppResult<IssueComment> {
    let _session = auth::SESSION.read().await;
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(
            "Comment body cannot be empty".to_string(),
        ));
    }

    let auth_state = auth::auth_status(&state.db, &state.github)
        .await
        .unwrap_or_default();

    let now = Utc::now().to_rfc3339();
    let optimistic_comment = IssueComment {
        id: format!("local-comment-{}", Uuid::new_v4()),
        author_login: auth_state
            .username
            .unwrap_or_else(|| "local-user".to_string()),
        author_avatar_url: auth_state.avatar_url,
        body: trimmed.to_string(),
        created_at: now.clone(),
        updated_at: now,
    };

    state.db.transaction(|conn| {
        let issue = queries::get_issue_by_id(conn, &issue_id)?;
        queries::insert_issue_comment(conn, &issue_id, &optimistic_comment)?;
        outbox::enqueue(
            conn,
            outbox::ACTION_ADD_COMMENT,
            &AddCommentPayload {
                local_comment_id: Some(optimistic_comment.id.clone()),
                issue_id: issue.id,
                repo_full_name: issue.repo_full_name,
                issue_number: issue.number,
                body: trimmed.to_string(),
            },
        )?;
        Ok(())
    })?;

    state.sync.nudge();
    let _ = app.emit("board:updated", ());
    Ok(optimistic_comment)
}

#[tauri::command]
pub async fn update_issue_comment(
    app: AppHandle,
    state: State<'_, AppState>,
    issue_id: String,
    comment_id: String,
    body: String,
) -> AppResult<IssueComment> {
    let _session = auth::SESSION.read().await;
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(
            "Comment body cannot be empty".to_string(),
        ));
    }

    let updated = state.db.transaction(|conn| {
        let (comment, maybe_payload) =
            queries::update_issue_comment_local(conn, &issue_id, &comment_id, trimmed)?;
        if let Some(payload) = maybe_payload {
            outbox::enqueue(conn, outbox::ACTION_UPDATE_COMMENT, &payload)?;
        }
        Ok(comment)
    })?;

    state.sync.nudge();
    let _ = app.emit("board:updated", ());
    Ok(updated)
}

#[tauri::command]
pub async fn proxy_github_image(state: State<'_, AppState>, url: String) -> AppResult<String> {
    let _session = auth::SESSION.read().await;
    let token = auth::get_token().ok().flatten();
    state
        .github
        .proxy_github_image(token.as_deref(), &url)
        .await
}

#[tauri::command]
pub async fn upload_issue_image(
    state: State<'_, AppState>,
    repo_full_name: String,
    filename: String,
    data_base64: String,
) -> AppResult<String> {
    let _session = auth::SESSION.read().await;
    let token = auth::get_token()?
        .ok_or_else(|| AppError::Auth("Sign in to GitHub before uploading images.".to_string()))?;
    state
        .github
        .upload_issue_image(&token, &repo_full_name, &filename, &data_base64)
        .await
}

#[tauri::command]
pub async fn list_repo_collaborators(
    state: State<'_, AppState>,
    repo_full_name: String,
) -> AppResult<Vec<UserRef>> {
    let _session = auth::SESSION.read().await;
    let token = auth::get_token()?
        .ok_or_else(|| AppError::Auth("Sign in to load repository people.".into()))?;
    state
        .github
        .fetch_repo_collaborators(&token, &repo_full_name)
        .await
}

#[tauri::command]
pub async fn transfer_issue(
    app: AppHandle,
    state: State<'_, AppState>,
    issue_id: String,
    target_repo_id: String,
) -> AppResult<Issue> {
    let _session = auth::SESSION.write().await;
    // Serialize transfers with full sync cycles so an in-flight poll cannot overwrite the
    // transferred issue with a stale snapshot after we update the local cache.
    let _cycle_guard = state.sync.acquire_cycle_lock().await;

    let (issue, target) = state.db.with_conn(|conn| {
        let issue = queries::get_issue_by_id(conn, &issue_id)?;
        let target = queries::get_repository_by_id(conn, &target_repo_id)?;
        let pending: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM sync_outbox WHERE status IN ('PENDING', 'IN_FLIGHT') AND (json_extract(payload_json, '$.issueId') = ?1 OR json_extract(payload_json, '$.remoteIssueId') = ?1))",
            [&issue_id], |row| row.get(0))?;
        if pending || issue.number <= 0 {
            return Err(AppError::InvalidInput("Wait for this issue to finish syncing before transferring.".into()));
        }
        if issue.repo_id == target.id {
            return Err(AppError::InvalidInput("Choose another repository.".into()));
        }
        Ok((issue, target))
    })?;
    let token =
        auth::get_token()?.ok_or_else(|| AppError::Auth("Sign in to transfer issues.".into()))?;
    let source_owner = issue.repo_full_name.split('/').next().unwrap_or("");
    let desired_status_label = issue.column_id.as_deref().and_then(|col_id| {
        state
            .db
            .with_conn(|conn| queries::get_column_by_id(conn, col_id))
            .ok()
            .map(|col| crate::sync::labels::target_status_label_for_column(&col))
    });

    // Cross-owner move: GitHub's native transferIssue mutation only works within one owner/org.
    // Create the issue in the destination repo, link both issues, and close the original.
    if !source_owner.eq_ignore_ascii_case(&target.owner) {
        let mut label_names: Vec<String> = issue
            .labels
            .iter()
            .filter(|l| !l.name.to_lowercase().starts_with("status:"))
            .map(|l| l.name.clone())
            .collect();

        // GitHub rejects issue creation with 422 when any requested label is missing in the
        // destination repository, so only carry over labels the destination already has. Ensure
        // the board's status label exists (creating it if needed) to preserve the issue's column.
        match state
            .github
            .list_repo_labels(&token, &target.full_name)
            .await
        {
            Ok(existing_labels) => {
                label_names.retain(|name| {
                    existing_labels
                        .iter()
                        .any(|l| l.name.eq_ignore_ascii_case(name))
                });
                if let Some(ref status_lbl) = desired_status_label {
                    let has_status = existing_labels
                        .iter()
                        .any(|l| l.name.eq_ignore_ascii_case(status_lbl));
                    let status_ready = has_status
                        || state
                            .github
                            .create_label(
                                &token,
                                &target.full_name,
                                status_lbl,
                                "3b4252",
                                Some("Board status"),
                            )
                            .await
                            .is_ok();
                    if status_ready {
                        if !label_names
                            .iter()
                            .any(|l| l.eq_ignore_ascii_case(status_lbl))
                        {
                            label_names.push(status_lbl.clone());
                        }
                    } else {
                        warn!(
                            "Could not ensure status label {} in {}; the transferred issue will rely on its local board column",
                            status_lbl, target.full_name
                        );
                    }
                }
            }
            Err(err) => {
                warn!(
                    "Could not list labels for {}; trying only the board status label: {err}",
                    target.full_name
                );
                label_names.clear();
                if let Some(ref status_lbl) = desired_status_label {
                    label_names.push(status_lbl.clone());
                }
            }
        }
        let assignee_logins: Vec<String> =
            issue.assignees.iter().map(|a| a.login.clone()).collect();
        let moved_body = if issue.body.trim().is_empty() {
            format!(
                "_Moved from {}#{} ({})_",
                issue.repo_full_name, issue.number, issue.html_url
            )
        } else {
            format!(
                "{}\n\n---\n_Moved from {}#{} ({})_",
                issue.body.trim_end(),
                issue.repo_full_name,
                issue.number,
                issue.html_url
            )
        };

        let created_rest = create_cross_owner_copy(
            &state.github,
            &token,
            &target.full_name,
            &issue.title,
            &moved_body,
            &label_names,
            &assignee_logins,
        )
        .await?;

        let new_domain =
            created_rest.into_domain(&target.id, &target.full_name, issue.column_id.clone());

        // Close the original so the old repository does not keep an open duplicate.
        if let Err(err) = state
            .github
            .patch_issue(
                &token,
                &issue.repo_full_name,
                issue.number,
                &IssuePatch {
                    state: Some(crate::models::IssueState::Closed),
                    ..Default::default()
                },
            )
            .await
        {
            // Roll the destination copy back so the failed move does not leave two open issues.
            let _ = state
                .github
                .patch_issue(
                    &token,
                    &target.full_name,
                    new_domain.number,
                    &IssuePatch {
                        state: Some(crate::models::IssueState::Closed),
                        ..Default::default()
                    },
                )
                .await;
            return Err(err);
        }

        // Best-effort back-link comment on the original (now closed) issue.
        if let Err(err) = state
            .github
            .post_comment(
                &token,
                &issue.repo_full_name,
                issue.number,
                &format!(
                    "Transferred to {}#{} ({})",
                    target.full_name, new_domain.number, new_domain.html_url
                ),
            )
            .await
        {
            warn!(
                "Transferred {}#{} but could not post back-link comment: {err}",
                issue.repo_full_name, issue.number
            );
        }

        let now = Utc::now().to_rfc3339();
        let saved = match state.db.with_conn(|conn| {
            queries::record_cross_owner_transfer(conn, &issue_id, &new_domain, &now)
        }) {
            Ok(saved) => saved,
            Err(err) => {
                return Err(AppError::Internal(format!(
                    "The issue was moved and the original was closed on GitHub, but the local cache could not be updated ({err}). Refresh the board to reconcile."
                )));
            }
        };
        state.sync.nudge();
        let _ = app.emit("board:updated", ());
        return Ok(saved);
    }

    let result = state
        .github
        .transfer_issue(&token, &issue.id, &target.id)
        .await?;
    let remote = &result["transferIssue"]["issue"];
    let new_id = remote["id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or(&issue.id)
        .to_string();
    let number = remote["number"]
        .as_i64()
        .ok_or_else(|| AppError::GraphQL("Transfer response missing issue number".into()))?;
    let url = remote["url"]
        .as_str()
        .ok_or_else(|| AppError::GraphQL("Transfer response missing URL".into()))?;
    let updated_at = remote["updatedAt"]
        .as_str()
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| Utc::now().to_rfc3339());

    // Parse labels & assignees returned by GitHub (GitHub may drop labels unavailable in destination).
    let mut labels: Vec<crate::models::IssueLabel> = remote["labels"]["nodes"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|l| {
                    Some(crate::models::IssueLabel {
                        name: l["name"].as_str()?.to_string(),
                        color: l["color"].as_str().unwrap_or("30363d").to_string(),
                        description: l["description"].as_str().map(ToOwned::to_owned),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let assignees: Vec<UserRef> = remote["assignees"]["nodes"]
        .as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|u| {
                    Some(UserRef {
                        login: u["login"].as_str()?.to_string(),
                        avatar_url: u["avatarUrl"].as_str().map(ToOwned::to_owned),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    // Preserve the board status label on the destination repo if GitHub dropped it during transfer.
    if let Some(ref target_label) = desired_status_label {
        let already_has_status = labels
            .iter()
            .any(|l| l.name.eq_ignore_ascii_case(target_label));
        if !already_has_status {
            let existing_names: Vec<String> = labels.iter().map(|l| l.name.clone()).collect();
            let mut swapped = state
                .github
                .swap_status_label(
                    &token,
                    &target.full_name,
                    number,
                    &existing_names,
                    target_label,
                )
                .await;
            if swapped.is_err() {
                // The destination repository may not have the board's status label yet.
                let _ = state
                    .github
                    .create_label(
                        &token,
                        &target.full_name,
                        target_label,
                        "3b4252",
                        Some("Board status"),
                    )
                    .await;
                swapped = state
                    .github
                    .swap_status_label(
                        &token,
                        &target.full_name,
                        number,
                        &existing_names,
                        target_label,
                    )
                    .await;
            }
            match swapped {
                Ok(refreshed_labels) => labels = refreshed_labels,
                Err(err) => warn!(
                    "Transferred {}#{} to {} but could not apply status label {}: {err}",
                    issue.repo_full_name, issue.number, target.full_name, target_label
                ),
            }
        }
    }

    let updated = state.db.with_conn(|conn| {
        queries::apply_issue_transfer(
            conn,
            &issue_id,
            &new_id,
            &target.id,
            number,
            url,
            &labels,
            &assignees,
            issue.column_id.as_deref(),
            &updated_at,
        )
    })?;
    state.sync.nudge();
    let _ = app.emit("board:updated", ());
    Ok(updated)
}

#[tauri::command]
pub async fn get_issue_context(
    app: AppHandle,
    state: State<'_, AppState>,
    issue_id: String,
    dependencies_only: Option<bool>,
) -> AppResult<serde_json::Value> {
    let _session = auth::SESSION.read().await;
    let issue = state
        .db
        .with_conn(|conn| queries::get_issue_by_id(conn, &issue_id))?;
    let token =
        auth::get_token()?.ok_or_else(|| AppError::Auth("Sign in to refresh context".into()))?;
    crate::github::rest::validate_repo_full_name(&issue.repo_full_name)?;
    let mut blocks = Vec::new();
    let mut blocked_by = Vec::new();
    for (endpoint, is_blocks) in [("blocking", true), ("blocked_by", false)] {
        let mut items = Vec::new();
        for page in 1..=5 {
            let url = format!(
                "https://api.github.com/repos/{}/issues/{}/dependencies/{}?per_page=100&page={}",
                issue.repo_full_name, issue.number, endpoint, page
            );
            let result = match state
                .github
                .get_conditional_json::<Vec<serde_json::Value>>(&token, &url, None)
                .await
            {
                Ok(res) => res,
                Err(AppError::GitHubApi { status, .. })
                    if status == 404 || status == 410 || status == 422 =>
                {
                    break;
                }
                Err(err) => return Err(err),
            };
            let crate::github::ConditionalResponse::Modified { data, .. } = result else {
                break;
            };
            let count = data.len();
            for item in data {
                let html_url = item["html_url"].as_str().unwrap_or_default().to_string();
                let repo_full_name = html_url
                    .strip_prefix("https://github.com/")
                    .and_then(|u| u.split_once("/issues/"))
                    .map(|(r, _)| r.to_string())
                    .or_else(|| {
                        item["repository_url"]
                            .as_str()
                            .and_then(|u| u.strip_prefix("https://api.github.com/repos/"))
                            .map(ToOwned::to_owned)
                    })
                    .unwrap_or_default();
                let Some(id) = item["node_id"].as_str().map(ToOwned::to_owned) else {
                    continue;
                };
                let Some(number) = item["number"].as_i64() else {
                    continue;
                };
                items.push(crate::models::IssueDependencyRef {
                    id,
                    repo_full_name,
                    number,
                    title: item["title"].as_str().unwrap_or_default().to_string(),
                    state: crate::models::IssueState::from_db(
                        item["state"].as_str().unwrap_or("open"),
                    ),
                    html_url,
                });
            }
            if count < 100 {
                break;
            }
        }
        if is_blocks {
            blocks = items;
        } else {
            blocked_by = items;
        }
    }
    let dependencies = crate::models::IssueDependencies { blocks, blocked_by };
    if dependencies_only == Some(true) {
        state
            .db
            .with_conn(|conn| queries::update_issue_dependencies(conn, &issue_id, &dependencies))?;
        return Ok(serde_json::json!({"dependencies":dependencies}));
    }
    let comments = state
        .github
        .fetch_issue_comments(&token, &issue.repo_full_name, issue.number)
        .await?;
    let (owner, repo) = issue
        .repo_full_name
        .split_once('/')
        .ok_or_else(|| AppError::InvalidInput("Invalid repository".into()))?;
    let (sub_issues, linked_prs) = state
        .github
        .fetch_issue_relations(&token, owner, repo, issue.number)
        .await?;

    let _ = state.db.with_conn(|conn| {
        queries::update_issue_dependencies(conn, &issue_id, &dependencies)?;
        queries::update_issue_linked_prs(conn, &issue_id, &linked_prs)?;
        let _ = complete_comment_count(&comments);
        queries::sync_full_remote_comments(conn, &issue_id, &comments)
    });
    let _ = app.emit("board:updated", ());

    Ok(serde_json::json!({
        "dependencies": dependencies,
        "comments": state.db.with_conn(|conn|queries::list_issue_comments(conn,&issue_id))?,
        "linkedPrs": linked_prs,
        "subIssues": sub_issues,
    }))
}

#[tauri::command]
pub async fn change_linked_pr(
    app: AppHandle,
    state: State<'_, AppState>,
    issue_id: String,
    repo: String,
    number: i64,
    sha: String,
    action: String,
) -> AppResult<Vec<crate::models::LinkedPr>> {
    let _session = auth::SESSION.read().await;
    let mut issue = state
        .db
        .with_conn(|conn| queries::get_issue_by_id(conn, &issue_id))?;
    let pr = issue
        .linked_prs
        .iter_mut()
        .find(|pr| {
            pr.number == number
                && pr.repo_full_name.as_deref() == Some(repo.as_str())
                && pr.head_sha.as_deref() == Some(sha.as_str())
        })
        .ok_or_else(|| {
            AppError::InvalidInput("Pull request changed. Refresh and try again.".into())
        })?;
    let token =
        auth::get_token()?.ok_or_else(|| AppError::Auth("Sign in to update a PR".into()))?;
    pr.state = state
        .github
        .change_pull_request(&token, &repo, number, &action, &sha)
        .await?;
    pr.merge_state_status = None;
    pr.checks_state = None;
    pr.review_decision = None;
    pr.mergeable = None;
    if let Err(err) = state.db.with_conn(|conn| {
        queries::update_issue_linked_prs(conn, &issue_id, &issue.linked_prs)?;
        conn.execute(
            "UPDATE issues SET enriched_at = NULL WHERE id = ?1",
            [&issue_id],
        )?;
        Ok(())
    }) {
        warn!("GitHub updated PR but cache update failed: {err}");
    }
    let _ = app.emit("board:updated", ());
    Ok(issue.linked_prs)
}
