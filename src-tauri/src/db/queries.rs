use std::collections::{HashMap, HashSet};

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use uuid::Uuid;

use crate::db::migrations::DEFAULT_LABEL_BOARD_ID;
use crate::db::outbox;
use crate::error::{AppError, AppResult};
use crate::models::{
    BoardColumn, BoardFilter, BoardSnapshot, CreateIssueInput, Issue, IssueComment,
    IssueDependencies, IssueDetail, IssueLabel, IssuePatch, IssueState, LinkedPr, ProjectV2Summary,
    QuickView, Repository, SubIssueRef, SyncConfig, SyncMode, SyncStatusEvent,
    UpdateCommentPayload, UpdateIssuePayload, UserRef, ViewCounts,
};

const SYNC_CONFIG_KEY: &str = "sync_config";
pub const MENTIONED_ISSUE_IDS_KEY: &str = "mentioned_issue_ids";
pub const COMMENTED_ISSUE_IDS_KEY: &str = "commented_issue_ids";

// ---------------------------------------------------------------------------
// App Settings (Key-Value)
// ---------------------------------------------------------------------------

pub fn get_setting(conn: &Connection, key: &str) -> AppResult<Option<String>> {
    let val = conn
        .query_row(
            "SELECT value FROM app_settings WHERE key = ?1",
            [key],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    Ok(val)
}

pub fn set_setting(conn: &Connection, key: &str, value: &str) -> AppResult<()> {
    let now = Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO app_settings (key, value, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, value, now],
    )?;
    Ok(())
}

pub fn delete_setting(conn: &Connection, key: &str) -> AppResult<()> {
    conn.execute("DELETE FROM app_settings WHERE key = ?1", [key])?;
    Ok(())
}

pub fn load_sync_config(conn: &Connection) -> AppResult<SyncConfig> {
    match get_setting(conn, SYNC_CONFIG_KEY)? {
        Some(raw) => Ok(serde_json::from_str(&raw)?),
        None => Ok(SyncConfig::default()),
    }
}

pub fn load_mentioned_issue_ids(conn: &Connection) -> HashSet<String> {
    match get_setting(conn, MENTIONED_ISSUE_IDS_KEY) {
        Ok(Some(raw)) => serde_json::from_str::<Vec<String>>(&raw)
            .unwrap_or_default()
            .into_iter()
            .collect(),
        _ => HashSet::new(),
    }
}

pub fn save_mentioned_issue_ids(conn: &Connection, ids: &[String]) -> AppResult<()> {
    let json = serde_json::to_string(ids)?;
    set_setting(conn, MENTIONED_ISSUE_IDS_KEY, &json)
}

pub fn load_commented_issue_ids(conn: &Connection) -> HashSet<String> {
    match get_setting(conn, COMMENTED_ISSUE_IDS_KEY) {
        Ok(Some(raw)) => serde_json::from_str::<Vec<String>>(&raw)
            .unwrap_or_default()
            .into_iter()
            .collect(),
        _ => HashSet::new(),
    }
}

pub fn save_commented_issue_ids(conn: &Connection, ids: &[String]) -> AppResult<()> {
    let json = serde_json::to_string(ids)?;
    set_setting(conn, COMMENTED_ISSUE_IDS_KEY, &json)
}

/// Returns the union of GitHub-synced `commented_issue_ids` and local `issue_comments`
/// authored by `current_user`.
pub fn load_participated_issue_ids(
    conn: &Connection,
    current_user: Option<&str>,
) -> HashSet<String> {
    let Some(user) = current_user.map(str::trim).filter(|s| !s.is_empty()) else {
        return HashSet::new();
    };
    let mut ids = load_commented_issue_ids(conn);
    let user_lower = user.to_lowercase();
    if let Ok(mut stmt) =
        conn.prepare("SELECT DISTINCT issue_id FROM issue_comments WHERE LOWER(author_login) = ?1")
    {
        if let Ok(rows) = stmt.query_map([user_lower], |row| row.get::<_, String>(0)) {
            for id in rows.flatten() {
                ids.insert(id);
            }
        }
    }
    ids
}

pub fn save_sync_config(conn: &Connection, config: &SyncConfig) -> AppResult<()> {
    let json = serde_json::to_string(config)?;
    set_setting(conn, SYNC_CONFIG_KEY, &json)?;

    // Keep projects_v2.is_active aligned with config.active_project_id.
    conn.execute("UPDATE projects_v2 SET is_active = 0", [])?;
    if let Some(ref active_id) = config.active_project_id {
        conn.execute(
            "UPDATE projects_v2 SET is_active = 1 WHERE id = ?1",
            [active_id],
        )?;
    }

    // Keep repositories.is_hidden aligned with tracked_repo_ids when explicitly configured.
    if config.tracking_paused() || !config.tracked_repo_ids.is_empty() {
        conn.execute("UPDATE repositories SET is_hidden = 1", [])?;
        for repo_id in &config.tracked_repo_ids {
            conn.execute(
                "UPDATE repositories SET is_hidden = 0 WHERE id = ?1",
                [repo_id],
            )?;
        }
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// Repositories
// ---------------------------------------------------------------------------

pub fn upsert_repository(
    conn: &Connection,
    repo: &Repository,
    etag: Option<&str>,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO repositories (id, owner, name, full_name, is_hidden, etag, last_synced_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(id) DO UPDATE SET
            owner = excluded.owner,
            name = excluded.name,
            full_name = excluded.full_name,
            etag = COALESCE(excluded.etag, repositories.etag),
            last_synced_at = COALESCE(excluded.last_synced_at, repositories.last_synced_at)",
        params![
            repo.id,
            repo.owner,
            repo.name,
            repo.full_name,
            repo.is_hidden,
            etag,
            repo.last_synced_at,
        ],
    )?;
    Ok(())
}

/// Batch-upserts repositories inside a single `BEGIN IMMEDIATE` SQLite transaction.
pub fn upsert_repositories_batch(conn: &Connection, repos: &[Repository]) -> AppResult<()> {
    if repos.is_empty() {
        return Ok(());
    }
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    upsert_repositories_in_tx(&tx, repos)?;
    tx.commit()?;
    Ok(())
}

/// Respect an explicit selection for newly discovered repos as well as cached ones.
pub fn upsert_repositories_in_tx(conn: &Connection, repos: &[Repository]) -> AppResult<()> {
    if repos.is_empty() {
        return Ok(());
    }
    let config = load_sync_config(conn)?;
    let explicit = config.tracking_paused() || !config.tracked_repo_ids.is_empty();
    let tracked: HashSet<_> = config.tracked_repo_ids.into_iter().collect();
    for repo in repos {
        if explicit {
            let mut repo = repo.clone();
            repo.is_hidden = !tracked.contains(&repo.id);
            upsert_repository(conn, &repo, None)?;
        } else {
            upsert_repository(conn, repo, None)?;
        }
    }
    Ok(())
}

pub fn set_repository_hidden(conn: &Connection, repo_id: &str, hidden: bool) -> AppResult<()> {
    conn.execute(
        "UPDATE repositories SET is_hidden = ?1 WHERE id = ?2",
        params![if hidden { 1 } else { 0 }, repo_id],
    )?;
    Ok(())
}

pub fn repository_etags(conn: &Connection) -> AppResult<HashMap<String, String>> {
    let mut stmt = conn.prepare("SELECT id, etag FROM repositories WHERE etag IS NOT NULL")?;
    let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

#[cfg(test)]
pub fn get_repository_etag(conn: &Connection, repo_id: &str) -> AppResult<Option<String>> {
    let etag = conn
        .query_row(
            "SELECT etag FROM repositories WHERE id = ?1",
            [repo_id],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()?
        .flatten();
    Ok(etag)
}

pub fn update_repository_sync_meta(
    conn: &Connection,
    repo_id: &str,
    etag: Option<&str>,
    last_synced_at: &str,
) -> AppResult<()> {
    conn.execute(
        "UPDATE repositories
         SET etag = ?1, last_synced_at = ?2
         WHERE id = ?3",
        params![etag, last_synced_at, repo_id],
    )?;
    Ok(())
}

pub fn get_repository_by_id(conn: &Connection, repo_id: &str) -> AppResult<Repository> {
    conn.query_row(
        "SELECT r.id, r.owner, r.name, r.full_name, r.is_hidden, r.last_synced_at,
                (SELECT COUNT(*) FROM issues i WHERE i.repo_id = r.id AND i.state = 'OPEN')
         FROM repositories r
         WHERE r.id = ?1",
        [repo_id],
        |row| {
            Ok(Repository {
                id: row.get(0)?,
                owner: row.get(1)?,
                name: row.get(2)?,
                full_name: row.get(3)?,
                is_hidden: row.get::<_, i64>(4)? != 0,
                last_synced_at: row.get(5)?,
                open_issue_count: row.get::<_, u32>(6)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("Repository {repo_id}")))
}

pub fn list_repositories(conn: &Connection, include_hidden: bool) -> AppResult<Vec<Repository>> {
    let sql = if include_hidden {
        "SELECT r.id, r.owner, r.name, r.full_name, r.is_hidden, r.last_synced_at,
                (SELECT COUNT(*) FROM issues i WHERE i.repo_id = r.id AND i.state = 'OPEN'
                    AND NOT EXISTS (SELECT 1 FROM hidden_issues h WHERE h.issue_id = i.id))
         FROM repositories r
         ORDER BY r.owner ASC, r.name ASC"
    } else {
        "SELECT r.id, r.owner, r.name, r.full_name, r.is_hidden, r.last_synced_at,
                (SELECT COUNT(*) FROM issues i WHERE i.repo_id = r.id AND i.state = 'OPEN'
                    AND NOT EXISTS (SELECT 1 FROM hidden_issues h WHERE h.issue_id = i.id))
         FROM repositories r
         WHERE r.is_hidden = 0
         ORDER BY r.owner ASC, r.name ASC"
    };

    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map([], |row| {
        Ok(Repository {
            id: row.get(0)?,
            owner: row.get(1)?,
            name: row.get(2)?,
            full_name: row.get(3)?,
            is_hidden: row.get::<_, i64>(4)? != 0,
            last_synced_at: row.get(5)?,
            open_issue_count: row.get::<_, u32>(6)?,
        })
    })?;

    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub fn mark_missing_open_issues_closed(
    conn: &Connection,
    repo_id: &str,
    open_issue_ids: &[String],
) -> AppResult<usize> {
    let mut stmt = conn.prepare(
        "SELECT id FROM issues WHERE repo_id = ?1 AND state = 'OPEN' AND id NOT LIKE 'local-%'",
    )?;
    let existing_ids: Vec<String> = stmt
        .query_map([repo_id], |row| row.get(0))?
        .collect::<Result<Vec<_>, _>>()?;

    let open_set: HashSet<&str> = open_issue_ids.iter().map(String::as_str).collect();
    let pending_mutations = outbox::pending_issue_mutations(conn)?;

    let mut closed_count = 0usize;
    for id in existing_ids {
        if !open_set.contains(id.as_str()) && !pending_mutations.contains(&id) {
            closed_count +=
                conn.execute("UPDATE issues SET state = 'CLOSED' WHERE id = ?1", [&id])?;
        }
    }
    Ok(closed_count)
}

// ---------------------------------------------------------------------------
// Projects v2 & Columns
// ---------------------------------------------------------------------------

pub fn upsert_project(conn: &Connection, project: &ProjectV2Summary) -> AppResult<()> {
    conn.execute(
        "INSERT INTO projects_v2 (id, owner, number, title, status_field_id, is_active)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(id) DO UPDATE SET
            owner = excluded.owner,
            number = excluded.number,
            title = excluded.title,
            status_field_id = excluded.status_field_id",
        params![
            project.id,
            project.owner,
            project.number,
            project.title,
            project.status_field_id,
            if project.is_active { 1 } else { 0 },
        ],
    )?;
    Ok(())
}

pub fn get_project_by_id(conn: &Connection, project_id: &str) -> AppResult<ProjectV2Summary> {
    conn.query_row(
        "SELECT id, owner, number, title, status_field_id, is_active
         FROM projects_v2
         WHERE id = ?1",
        [project_id],
        |row| {
            Ok(ProjectV2Summary {
                id: row.get(0)?,
                owner: row.get(1)?,
                number: row.get(2)?,
                title: row.get(3)?,
                status_field_id: row.get(4)?,
                is_active: row.get::<_, i64>(5)? != 0,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("Project {project_id}")))
}

pub fn list_projects(conn: &Connection) -> AppResult<Vec<ProjectV2Summary>> {
    let mut stmt = conn.prepare(
        "SELECT id, owner, number, title, status_field_id, is_active
         FROM projects_v2
         ORDER BY owner ASC, number ASC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(ProjectV2Summary {
            id: row.get(0)?,
            owner: row.get(1)?,
            number: row.get(2)?,
            title: row.get(3)?,
            status_field_id: row.get(4)?,
            is_active: row.get::<_, i64>(5)? != 0,
        })
    })?;

    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub fn upsert_board_column(conn: &Connection, column: &BoardColumn) -> AppResult<()> {
    conn.execute(
        "INSERT INTO board_columns (id, board_id, name, position, project_option_id, mapped_label)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(id) DO UPDATE SET
            board_id = excluded.board_id,
            name = excluded.name,
            position = excluded.position,
            project_option_id = excluded.project_option_id,
            mapped_label = excluded.mapped_label",
        params![
            column.id,
            column.board_id,
            column.name,
            column.position,
            column.project_option_id,
            column.mapped_label,
        ],
    )?;
    Ok(())
}

pub fn get_column_by_id(conn: &Connection, column_id: &str) -> AppResult<BoardColumn> {
    conn.query_row(
        "SELECT id, board_id, name, position, project_option_id, mapped_label
         FROM board_columns
         WHERE id = ?1",
        [column_id],
        |row| {
            Ok(BoardColumn {
                id: row.get(0)?,
                board_id: row.get(1)?,
                name: row.get(2)?,
                position: row.get(3)?,
                project_option_id: row.get(4)?,
                mapped_label: row.get(5)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("Board column {column_id}")))
}

pub fn list_columns_for_board(conn: &Connection, board_id: &str) -> AppResult<Vec<BoardColumn>> {
    let mut stmt = conn.prepare(
        "SELECT id, board_id, name, position, project_option_id, mapped_label
         FROM board_columns
         WHERE board_id = ?1
         ORDER BY position ASC",
    )?;
    let rows = stmt.query_map([board_id], |row| {
        Ok(BoardColumn {
            id: row.get(0)?,
            board_id: row.get(1)?,
            name: row.get(2)?,
            position: row.get(3)?,
            project_option_id: row.get(4)?,
            mapped_label: row.get(5)?,
        })
    })?;

    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub fn active_board_id(config: &SyncConfig) -> &str {
    match config.mode {
        SyncMode::ProjectsV2 | SyncMode::Hybrid => config
            .active_project_id
            .as_deref()
            .unwrap_or(DEFAULT_LABEL_BOARD_ID),
        SyncMode::Labels => DEFAULT_LABEL_BOARD_ID,
    }
}

// ---------------------------------------------------------------------------
// Issues & Board Snapshot
// ---------------------------------------------------------------------------

pub fn upsert_issue(conn: &Connection, issue: &Issue) -> AppResult<()> {
    upsert_issue_with_protection(conn, issue, false)
}

fn upsert_issue_with_protection(
    conn: &Connection,
    issue: &Issue,
    preserve_local_status: bool,
) -> AppResult<()> {
    let assignees_json = serde_json::to_string(&issue.assignees)?;
    let labels_json = serde_json::to_string(&issue.labels)?;
    let linked_prs_json = serde_json::to_string(&issue.linked_prs)?;
    let dependencies_json = serde_json::to_string(&issue.dependencies)?;

    let sql = if preserve_local_status {
        "INSERT INTO issues (
            id, repo_id, number, title, body, state, column_id, project_item_id,
            parent_issue_id, author_login, assignees_json, labels_json, linked_prs_json,
            dependencies_json, html_url, created_at, updated_at, comments_count, seen_comments_count, author_avatar_url
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?18, ?19)
        ON CONFLICT(id) DO UPDATE SET
            title = issues.title,
            body = issues.body,
            state = issues.state,
            column_id = issues.column_id,
            project_item_id = COALESCE(excluded.project_item_id, issues.project_item_id),
            parent_issue_id = COALESCE(excluded.parent_issue_id, issues.parent_issue_id),
            enriched_at = CASE WHEN issues.updated_at = excluded.updated_at AND issues.comments_count = excluded.comments_count THEN issues.enriched_at END,
            author_avatar_url = COALESCE(excluded.author_avatar_url, issues.author_avatar_url),
            author_login = COALESCE(excluded.author_login, issues.author_login),
            assignees_json = issues.assignees_json,
            labels_json = issues.labels_json,
            linked_prs_json = CASE
                WHEN excluded.linked_prs_json = '[]' AND issues.linked_prs_json != '[]'
                THEN issues.linked_prs_json
                ELSE excluded.linked_prs_json
            END,
            dependencies_json = CASE
                WHEN excluded.dependencies_json = '{\"blocks\":[],\"blockedBy\":[]}' AND issues.dependencies_json != '{\"blocks\":[],\"blockedBy\":[]}'
                THEN issues.dependencies_json
                ELSE excluded.dependencies_json
            END,
            html_url = excluded.html_url,
            updated_at = excluded.updated_at,
            comments_count = excluded.comments_count,
            seen_comments_count = CASE
                WHEN issues.seen_comments_count IS NULL THEN excluded.comments_count
                WHEN excluded.comments_count < issues.seen_comments_count THEN excluded.comments_count
                ELSE issues.seen_comments_count
            END"
    } else {
        "INSERT INTO issues (
            id, repo_id, number, title, body, state, column_id, project_item_id,
            parent_issue_id, author_login, assignees_json, labels_json, linked_prs_json,
            dependencies_json, html_url, created_at, updated_at, comments_count, seen_comments_count, author_avatar_url
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?18, ?19)
        ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            body = excluded.body,
            state = excluded.state,
            column_id = COALESCE(excluded.column_id, issues.column_id),
            project_item_id = COALESCE(excluded.project_item_id, issues.project_item_id),
            parent_issue_id = COALESCE(excluded.parent_issue_id, issues.parent_issue_id),
            enriched_at = CASE WHEN issues.updated_at = excluded.updated_at AND issues.comments_count = excluded.comments_count THEN issues.enriched_at END,
            author_avatar_url = COALESCE(excluded.author_avatar_url, issues.author_avatar_url),
            author_login = COALESCE(excluded.author_login, issues.author_login),
            assignees_json = excluded.assignees_json,
            labels_json = excluded.labels_json,
            linked_prs_json = CASE
                WHEN excluded.linked_prs_json = '[]' AND issues.linked_prs_json != '[]'
                THEN issues.linked_prs_json
                ELSE excluded.linked_prs_json
            END,
            dependencies_json = CASE
                WHEN excluded.dependencies_json = '{\"blocks\":[],\"blockedBy\":[]}' AND issues.dependencies_json != '{\"blocks\":[],\"blockedBy\":[]}'
                THEN issues.dependencies_json
                ELSE excluded.dependencies_json
            END,
            html_url = excluded.html_url,
            updated_at = excluded.updated_at,
            comments_count = excluded.comments_count,
            seen_comments_count = CASE
                WHEN issues.seen_comments_count IS NULL THEN excluded.comments_count
                WHEN excluded.comments_count < issues.seen_comments_count THEN excluded.comments_count
                ELSE issues.seen_comments_count
            END"
    };

    conn.execute(
        sql,
        params![
            issue.id,
            issue.repo_id,
            issue.number,
            issue.title,
            issue.body,
            issue.state.as_str(),
            issue.column_id,
            issue.project_item_id,
            issue.parent_issue_id,
            issue.author_login,
            assignees_json,
            labels_json,
            linked_prs_json,
            dependencies_json,
            issue.html_url,
            issue.created_at,
            issue.updated_at,
            issue.comments_count,
            issue.author_avatar_url,
        ],
    )?;
    Ok(())
}

/// Updates only `linked_prs_json` for an issue so lazy relation enrichment never clobbers
/// concurrent local mutations (`title`, `body`, `state`, `column_id`, `labels`, `assignees`).
pub fn update_issue_linked_prs(
    conn: &Connection,
    issue_id: &str,
    linked_prs: &[LinkedPr],
) -> AppResult<()> {
    let linked_prs_json = serde_json::to_string(linked_prs)?;
    conn.execute(
        "UPDATE issues SET linked_prs_json = ?1 WHERE id = ?2",
        params![linked_prs_json, issue_id],
    )?;
    Ok(())
}

/// Updates only `dependencies_json` for an issue (including clearing it when relationships are removed).
pub fn update_issue_dependencies(
    conn: &Connection,
    issue_id: &str,
    dependencies: &IssueDependencies,
) -> AppResult<()> {
    let dependencies_json = serde_json::to_string(dependencies)?;
    conn.execute(
        "UPDATE issues SET dependencies_json = ?1 WHERE id = ?2",
        params![dependencies_json, issue_id],
    )?;
    Ok(())
}

/// Upserts a batch of remote issues inside an already-active SQLite transaction while enforcing
/// `PendingOutboxDominatesRemotePoll`.
pub fn upsert_issues_in_tx(conn: &Connection, issues: &[Issue]) -> AppResult<()> {
    if issues.is_empty() {
        return Ok(());
    }
    let protected_ids = outbox::pending_issue_mutations(conn)?;
    for issue in issues {
        let protected = protected_ids.contains(&issue.id);
        upsert_issue_with_protection(conn, issue, protected)?;
    }
    Ok(())
}

/// Batch-upserts remote issues inside a single `BEGIN IMMEDIATE` transaction while enforcing
/// `PendingOutboxDominatesRemotePoll`: issues with a `PENDING` or `IN_FLIGHT` `MOVE_STATUS` or
/// `UPDATE_ISSUE` outbox job keep their local `title`, `body`, `state`, `column_id`,
/// `assignees_json`, and `labels_json`.
pub fn upsert_issues_batch(conn: &Connection, issues: &[Issue]) -> AppResult<()> {
    if issues.is_empty() {
        return Ok(());
    }
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    upsert_issues_in_tx(&tx, issues)?;
    tx.commit()?;
    Ok(())
}

/// Applies a completed GitHub issue transfer in SQLite, migrating pins/hides/comments when
/// GitHub assigns a new node ID and invalidating source & destination repository ETags.
#[allow(clippy::too_many_arguments)]
pub fn apply_issue_transfer(
    conn: &Connection,
    old_issue_id: &str,
    new_issue_id: &str,
    target_repo_id: &str,
    new_number: i64,
    new_html_url: &str,
    labels: &[IssueLabel],
    assignees: &[UserRef],
    column_id: Option<&str>,
    updated_at: &str,
) -> AppResult<Issue> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let existing = get_issue_by_id(&tx, old_issue_id)?;
    let old_repo_id = existing.repo_id.clone();
    let labels_json = serde_json::to_string(labels)?;
    let assignees_json = serde_json::to_string(assignees)?;

    if new_issue_id == old_issue_id {
        tx.execute(
            "UPDATE issues
             SET repo_id = ?1, number = ?2, html_url = ?3, updated_at = ?4,
                 labels_json = ?5, assignees_json = ?6, column_id = COALESCE(?7, column_id)
             WHERE id = ?8",
            params![
                target_repo_id,
                new_number,
                new_html_url,
                updated_at,
                labels_json,
                assignees_json,
                column_id,
                old_issue_id,
            ],
        )?;
    } else {
        let was_pinned: Option<(i32, String)> = tx
            .query_row(
                "SELECT position, pinned_at FROM pinned_items WHERE issue_id = ?1",
                [old_issue_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let was_hidden: Option<String> = tx
            .query_row(
                "SELECT hidden_at FROM hidden_issues WHERE issue_id = ?1",
                [old_issue_id],
                |row| row.get(0),
            )
            .optional()?;
        let cached_comments = list_issue_comments(&tx, old_issue_id)?;
        let seen_comments: Option<u32> = tx
            .query_row(
                "SELECT seen_comments_count FROM issues WHERE id = ?1",
                [old_issue_id],
                |row| row.get(0),
            )
            .optional()?
            .flatten();

        let target_repo = get_repository_by_id(&tx, target_repo_id)?;
        let mut migrated = existing.clone();
        migrated.id = new_issue_id.to_string();
        migrated.repo_id = target_repo.id.clone();
        migrated.repo_full_name = target_repo.full_name.clone();
        migrated.number = new_number;
        migrated.html_url = new_html_url.to_string();
        migrated.labels = labels.to_vec();
        migrated.assignees = assignees.to_vec();
        if let Some(col) = column_id {
            migrated.column_id = Some(col.to_string());
        }
        migrated.updated_at = updated_at.to_string();

        tx.execute(
            "UPDATE issues SET parent_issue_id = ?1 WHERE parent_issue_id = ?2",
            params![new_issue_id, old_issue_id],
        )?;
        tx.execute("DELETE FROM issues WHERE id = ?1", [old_issue_id])?;
        upsert_issue(&tx, &migrated)?;
        if let Some((pos, pinned_at)) = was_pinned {
            tx.execute(
                "INSERT OR REPLACE INTO pinned_items (issue_id, position, pinned_at) VALUES (?1, ?2, ?3)",
                params![new_issue_id, pos, pinned_at],
            )?;
        }
        if let Some(hidden_at) = was_hidden {
            tx.execute(
                "INSERT OR REPLACE INTO hidden_issues (issue_id, hidden_at) VALUES (?1, ?2)",
                params![new_issue_id, hidden_at],
            )?;
        }
        upsert_issue_comments(&tx, new_issue_id, &cached_comments)?;
        // Restore the previous read position after inserting the transferred issue.
        let seen_after = seen_comments.unwrap_or(migrated.comments_count);
        tx.execute(
            "UPDATE issues SET comments_count = ?1, seen_comments_count = ?2 WHERE id = ?3",
            params![migrated.comments_count, seen_after, new_issue_id],
        )?;
    }

    // Invalidate ETags on source and destination repos so the next sync reconciles both cleanly.
    tx.execute(
        "UPDATE repositories SET etag = NULL WHERE id IN (?1, ?2)",
        params![old_repo_id, target_repo_id],
    )?;

    let updated = get_issue_by_id(&tx, new_issue_id)?;
    tx.commit()?;
    Ok(updated)
}

/// Persists a cross-owner transfer in SQLite: closes the original issue in the source repository,
/// inserts the newly created issue in the destination repository, migrates pin/hide state, and
/// clears both repositories' ETags.
pub fn record_cross_owner_transfer(
    conn: &Connection,
    old_issue_id: &str,
    new_issue: &Issue,
    closed_at: &str,
) -> AppResult<Issue> {
    let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
    let existing = get_issue_by_id(&tx, old_issue_id)?;
    let old_repo_id = existing.repo_id.clone();

    let was_pinned: Option<(i32, String)> = tx
        .query_row(
            "SELECT position, pinned_at FROM pinned_items WHERE issue_id = ?1",
            [old_issue_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let was_hidden: Option<String> = tx
        .query_row(
            "SELECT hidden_at FROM hidden_issues WHERE issue_id = ?1",
            [old_issue_id],
            |row| row.get(0),
        )
        .optional()?;

    // Mark original issue CLOSED in the source repository and clear its pin/hide flags.
    tx.execute(
        "UPDATE issues SET state = 'CLOSED', updated_at = ?1 WHERE id = ?2",
        params![closed_at, old_issue_id],
    )?;
    tx.execute(
        "DELETE FROM pinned_items WHERE issue_id = ?1",
        [old_issue_id],
    )?;
    tx.execute(
        "DELETE FROM hidden_issues WHERE issue_id = ?1",
        [old_issue_id],
    )?;

    upsert_issue(&tx, new_issue)?;
    if let Some((pos, pinned_at)) = was_pinned {
        tx.execute(
            "INSERT OR REPLACE INTO pinned_items (issue_id, position, pinned_at) VALUES (?1, ?2, ?3)",
            params![new_issue.id, pos, pinned_at],
        )?;
    }
    if let Some(hidden_at) = was_hidden {
        tx.execute(
            "INSERT OR REPLACE INTO hidden_issues (issue_id, hidden_at) VALUES (?1, ?2)",
            params![new_issue.id, hidden_at],
        )?;
    }

    tx.execute(
        "UPDATE repositories SET etag = NULL WHERE id IN (?1, ?2)",
        params![old_repo_id, new_issue.repo_id],
    )?;

    let saved = get_issue_by_id(&tx, &new_issue.id)?;
    tx.commit()?;
    Ok(saved)
}

/// Lists open GitHub-backed issue node IDs (excluding unsynced local issues) for batched enrichment.
pub fn issues_due_for_enrichment(conn: &Connection, limit: usize) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT i.id
         FROM issues i
         INNER JOIN repositories r ON r.id = i.repo_id
         WHERE i.state = 'OPEN' AND i.number > 0 AND r.is_hidden = 0
           AND (i.enriched_at IS NULL OR i.enriched_at <= datetime('now', '-10 minutes'))
         ORDER BY i.enriched_at, i.updated_at DESC
         LIMIT ?1",
    )?;
    let rows = stmt.query_map([limit as i64], |row| row.get::<_, String>(0))?;
    let mut ids = Vec::new();
    for row in rows {
        ids.push(row?);
    }
    Ok(ids)
}

/// Returns cached closed issues for the requested repositories ordered by `updated_at` desc.
pub fn list_closed_issues_for_repos(
    conn: &Connection,
    repo_ids: &[String],
    limit: usize,
) -> AppResult<Vec<Issue>> {
    if repo_ids.is_empty() || limit == 0 {
        return Ok(Vec::new());
    }
    let repo_set: HashSet<&str> = repo_ids.iter().map(String::as_str).collect();
    let mut stmt = conn.prepare(
        "SELECT i.id, i.repo_id, r.full_name, i.number, i.title, i.body, i.state,
                i.column_id, i.project_item_id, i.parent_issue_id, i.author_login,
                i.assignees_json, i.labels_json, i.linked_prs_json, i.dependencies_json,
                i.html_url, i.created_at, i.updated_at,
                EXISTS(SELECT 1 FROM pinned_items p WHERE p.issue_id = i.id),
                EXISTS(SELECT 1 FROM hidden_issues h WHERE h.issue_id = i.id),
                i.comments_count, i.seen_comments_count, i.author_avatar_url
         FROM issues i
         INNER JOIN repositories r ON r.id = i.repo_id
         WHERE i.state = 'CLOSED'
         ORDER BY i.updated_at DESC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(RawIssueRow {
            id: row.get(0)?,
            repo_id: row.get(1)?,
            repo_full_name: row.get(2)?,
            number: row.get(3)?,
            title: row.get(4)?,
            body: row.get(5)?,
            state: row.get(6)?,
            column_id: row.get(7)?,
            project_item_id: row.get(8)?,
            parent_issue_id: row.get(9)?,
            author_avatar_url: row.get(22)?,
            author_login: row.get(10)?,
            assignees_json: row.get(11)?,
            labels_json: row.get(12)?,
            linked_prs_json: row.get(13)?,
            dependencies_json: row.get(14)?,
            html_url: row.get(15)?,
            created_at: row.get(16)?,
            updated_at: row.get(17)?,
            is_pinned: row.get::<_, i64>(18)? != 0,
            is_hidden: row.get::<_, i64>(19)? != 0,
            comments_count: row.get::<_, u32>(20)?,
            seen_comments_count: row.get::<_, Option<u32>>(21)?,
        })
    })?;

    let mut out = Vec::new();
    for item in rows {
        let raw = item?;
        if repo_set.contains(raw.repo_id.as_str()) {
            out.push(raw_row_to_issue(raw, Vec::new()));
            if out.len() >= limit {
                break;
            }
        }
    }
    Ok(out)
}

/// Replaces a temporary optimistic local issue with the real GitHub issue after `CREATE_ISSUE` syncs.
pub fn replace_local_issue(
    conn: &Connection,
    local_issue_id: &str,
    remote_issue: &Issue,
) -> AppResult<()> {
    let was_pinned: Option<(i32, String)> = conn
        .query_row(
            "SELECT position, pinned_at FROM pinned_items WHERE issue_id = ?1",
            [local_issue_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let was_hidden: Option<String> = conn
        .query_row(
            "SELECT hidden_at FROM hidden_issues WHERE issue_id = ?1",
            [local_issue_id],
            |row| row.get(0),
        )
        .optional()?;

    let mut merged = remote_issue.clone();
    if outbox::pending_issue_mutations(conn)?.contains(local_issue_id) {
        let local = get_issue_by_id(conn, local_issue_id)?;
        merged.title = local.title;
        merged.body = local.body;
        merged.state = local.state;
        merged.column_id = local.column_id;
        merged.labels = local.labels;
        merged.assignees = local.assignees;
    }
    upsert_issue(conn, &merged)?;
    conn.execute(
        "UPDATE issue_comments SET issue_id=?1 WHERE issue_id=?2",
        params![remote_issue.id, local_issue_id],
    )?;
    conn.execute("UPDATE issues SET comments_count=max(comments_count,(SELECT count(*) FROM issue_comments WHERE issue_id=?1)) WHERE id=?1",[&remote_issue.id])?;
    conn.execute("UPDATE sync_outbox SET payload_json=json_set(payload_json,'$.issueId',?1,'$.issueNumber',?2)
        WHERE json_extract(payload_json,'$.issueId')=?3",params![remote_issue.id,remote_issue.number,local_issue_id])?;
    conn.execute("DELETE FROM issues WHERE id = ?1", [local_issue_id])?;

    if let Some((pos, pinned_at)) = was_pinned {
        conn.execute(
            "INSERT OR REPLACE INTO pinned_items (issue_id, position, pinned_at) VALUES (?1, ?2, ?3)",
            params![remote_issue.id, pos, pinned_at],
        )?;
    }
    if let Some(hidden_at) = was_hidden {
        conn.execute(
            "INSERT OR REPLACE INTO hidden_issues (issue_id, hidden_at) VALUES (?1, ?2)",
            params![remote_issue.id, hidden_at],
        )?;
    }
    Ok(())
}

struct RawIssueRow {
    id: String,
    repo_id: String,
    repo_full_name: String,
    number: i64,
    title: String,
    body: String,
    state: String,
    column_id: Option<String>,
    project_item_id: Option<String>,
    parent_issue_id: Option<String>,
    author_avatar_url: Option<String>,
    author_login: Option<String>,
    assignees_json: String,
    labels_json: String,
    linked_prs_json: String,
    dependencies_json: String,
    html_url: String,
    created_at: String,
    updated_at: String,
    is_pinned: bool,
    is_hidden: bool,
    comments_count: u32,
    seen_comments_count: Option<u32>,
}

fn raw_row_to_issue(raw: RawIssueRow, sub_issues: Vec<SubIssueRef>) -> Issue {
    let assignees: Vec<UserRef> = serde_json::from_str(&raw.assignees_json).unwrap_or_default();
    let labels: Vec<IssueLabel> = serde_json::from_str(&raw.labels_json).unwrap_or_default();
    let linked_prs: Vec<LinkedPr> = serde_json::from_str(&raw.linked_prs_json).unwrap_or_default();
    let dependencies: IssueDependencies =
        serde_json::from_str(&raw.dependencies_json).unwrap_or_default();
    let seen = raw.seen_comments_count.unwrap_or(raw.comments_count);
    let new_comments_count = raw.comments_count.saturating_sub(seen);

    Issue {
        id: raw.id,
        repo_id: raw.repo_id,
        repo_full_name: raw.repo_full_name,
        number: raw.number,
        title: raw.title,
        body: raw.body,
        state: IssueState::from_db(&raw.state),
        column_id: raw.column_id,
        project_item_id: raw.project_item_id,
        parent_issue_id: raw.parent_issue_id,
        author_avatar_url: raw.author_avatar_url,
        author_login: raw.author_login,
        assignees,
        labels,
        linked_prs,
        sub_issues,
        dependencies,
        html_url: raw.html_url,
        created_at: raw.created_at,
        updated_at: raw.updated_at,
        is_pinned: raw.is_pinned,
        is_hidden: raw.is_hidden,
        comments_count: raw.comments_count,
        new_comments_count,
        has_new_comments: new_comments_count > 0,
    }
}

pub fn get_issue_by_id(conn: &Connection, issue_id: &str) -> AppResult<Issue> {
    let raw = conn
        .query_row(
            "SELECT i.id, i.repo_id, r.full_name, i.number, i.title, i.body, i.state,
                    i.column_id, i.project_item_id, i.parent_issue_id, i.author_login,
                    i.assignees_json, i.labels_json, i.linked_prs_json, i.dependencies_json,
                    i.html_url, i.created_at, i.updated_at,
                    EXISTS(SELECT 1 FROM pinned_items p WHERE p.issue_id = i.id),
                    EXISTS(SELECT 1 FROM hidden_issues h WHERE h.issue_id = i.id),
                    i.comments_count, i.seen_comments_count, i.author_avatar_url
             FROM issues i
             INNER JOIN repositories r ON r.id = i.repo_id
             WHERE i.id = ?1",
            [issue_id],
            |row| {
                Ok(RawIssueRow {
                    id: row.get(0)?,
                    repo_id: row.get(1)?,
                    repo_full_name: row.get(2)?,
                    number: row.get(3)?,
                    title: row.get(4)?,
                    body: row.get(5)?,
                    state: row.get(6)?,
                    column_id: row.get(7)?,
                    project_item_id: row.get(8)?,
                    parent_issue_id: row.get(9)?,
                    author_avatar_url: row.get(22)?,
                    author_login: row.get(10)?,
                    assignees_json: row.get(11)?,
                    labels_json: row.get(12)?,
                    linked_prs_json: row.get(13)?,
                    dependencies_json: row.get(14)?,
                    html_url: row.get(15)?,
                    created_at: row.get(16)?,
                    updated_at: row.get(17)?,
                    is_pinned: row.get::<_, i64>(18)? != 0,
                    is_hidden: row.get::<_, i64>(19)? != 0,
                    comments_count: row.get::<_, u32>(20)?,
                    seen_comments_count: row.get::<_, Option<u32>>(21)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("Issue {issue_id}")))?;

    let mut sub_stmt = conn.prepare(
        "SELECT id, number, title, state, html_url
         FROM issues
         WHERE parent_issue_id = ?1
         ORDER BY number ASC",
    )?;
    let sub_rows = sub_stmt.query_map([issue_id], |row| {
        let state_str: String = row.get(3)?;
        Ok(SubIssueRef {
            id: row.get(0)?,
            number: row.get(1)?,
            title: row.get(2)?,
            state: IssueState::from_db(&state_str),
            html_url: row.get(4)?,
        })
    })?;
    let mut sub_issues = Vec::new();
    for s in sub_rows {
        sub_issues.push(s?);
    }

    Ok(raw_row_to_issue(raw, sub_issues))
}

pub fn get_board_snapshot(
    conn: &Connection,
    filter: &BoardFilter,
    sync_status: SyncStatusEvent,
    current_user: Option<String>,
) -> AppResult<BoardSnapshot> {
    let sync_config = load_sync_config(conn)?;
    let repositories = list_repositories(conn, true)?;
    let projects = list_projects(conn)?;

    let board_id = active_board_id(&sync_config);
    let mut columns = list_columns_for_board(conn, board_id)?;
    if columns.is_empty() && board_id != DEFAULT_LABEL_BOARD_ID {
        columns = list_columns_for_board(conn, DEFAULT_LABEL_BOARD_ID)?;
    }

    let pinned_issue_ids: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT p.issue_id
             FROM pinned_items p
             WHERE NOT EXISTS (SELECT 1 FROM hidden_issues h WHERE h.issue_id = p.issue_id)
             ORDER BY p.position ASC, p.pinned_at ASC",
        )?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        let mut ids = Vec::new();
        for id in rows {
            ids.push(id?);
        }
        ids
    };

    let hidden_issue_count: u32 = conn.query_row(
        "SELECT COUNT(*)
         FROM hidden_issues h
         INNER JOIN issues i ON i.id = h.issue_id
         WHERE i.state = 'OPEN'",
        [],
        |row| row.get(0),
    )?;

    // Load all candidate issues joined with repositories, then build sub-issue trees & apply filters.
    let mut stmt = conn.prepare(
        "SELECT i.id, i.repo_id, r.full_name, i.number, i.title, i.body, i.state,
                i.column_id, i.project_item_id, i.parent_issue_id, i.author_login,
                i.assignees_json, i.labels_json, i.linked_prs_json, i.dependencies_json,
                i.html_url, i.created_at, i.updated_at,
                EXISTS(SELECT 1 FROM pinned_items p WHERE p.issue_id = i.id),
                EXISTS(SELECT 1 FROM hidden_issues h WHERE h.issue_id = i.id),
                i.comments_count, i.seen_comments_count, i.author_avatar_url,
                r.is_hidden
         FROM issues i
         INNER JOIN repositories r ON r.id = i.repo_id
         WHERE i.parent_issue_id IS NOT NULL OR (
             (?1 OR i.state='OPEN') AND (?2 OR r.is_hidden=0)
             AND NOT EXISTS (SELECT 1 FROM hidden_issues h WHERE h.issue_id=i.id))
         ORDER BY i.updated_at DESC",
    )?;

    let mut raw_rows: Vec<(RawIssueRow, bool)> = Vec::new();
    let mapped = stmt.query_map(
        params![filter.include_closed, filter.show_hidden_repos],
        |row| {
            let raw = RawIssueRow {
                id: row.get(0)?,
                repo_id: row.get(1)?,
                repo_full_name: row.get(2)?,
                number: row.get(3)?,
                title: row.get(4)?,
                body: row.get(5)?,
                state: row.get(6)?,
                column_id: row.get(7)?,
                project_item_id: row.get(8)?,
                parent_issue_id: row.get(9)?,
                author_avatar_url: row.get(22)?,
                author_login: row.get(10)?,
                assignees_json: row.get(11)?,
                labels_json: row.get(12)?,
                linked_prs_json: row.get(13)?,
                dependencies_json: row.get(14)?,
                html_url: row.get(15)?,
                created_at: row.get(16)?,
                updated_at: row.get(17)?,
                is_pinned: row.get::<_, i64>(18)? != 0,
                is_hidden: row.get::<_, i64>(19)? != 0,
                comments_count: row.get::<_, u32>(20)?,
                seen_comments_count: row.get::<_, Option<u32>>(21)?,
            };
            let repo_hidden = row.get::<_, i64>(23)? != 0;
            Ok((raw, repo_hidden))
        },
    )?;

    for item in mapped {
        raw_rows.push(item?);
    }

    // Group sub-issues by parent_issue_id.
    let mut children_map: HashMap<String, Vec<SubIssueRef>> = HashMap::new();
    for (raw, _) in &raw_rows {
        if let Some(ref parent_id) = raw.parent_issue_id {
            children_map
                .entry(parent_id.clone())
                .or_default()
                .push(SubIssueRef {
                    id: raw.id.clone(),
                    number: raw.number,
                    title: raw.title.clone(),
                    state: IssueState::from_db(&raw.state),
                    html_url: Some(raw.html_url.clone()),
                });
        }
    }

    let search_lower = {
        let trimmed = filter.search.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_lowercase())
        }
    };
    let assignee_lower = filter
        .assignee
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_lowercase);
    let required_labels: Vec<String> = filter
        .labels
        .iter()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let current_user_lower = current_user.as_deref().map(str::to_lowercase);
    let mentioned_ids = load_mentioned_issue_ids(conn);
    let participated_ids = load_participated_issue_ids(conn, current_user.as_deref());
    let mention_handle = current_user_lower.as_deref().map(|u| format!("@{u}"));

    let mut view_counts = ViewCounts::default();
    let mut issues = Vec::new();
    for (raw, repo_hidden) in raw_rows {
        if !filter.show_hidden_repos && repo_hidden {
            continue;
        }
        let sub_issues = children_map.remove(&raw.id).unwrap_or_default();
        let issue = raw_row_to_issue(raw, sub_issues);

        if issue.is_hidden {
            continue;
        }
        if !filter.include_closed && issue.state == IssueState::Closed {
            continue;
        }
        if !filter.repo_ids.is_empty() && !filter.repo_ids.contains(&issue.repo_id) {
            continue;
        }
        if let Some(ref needle) = search_lower {
            let num_token = format!("#{}", issue.number);
            let matches = issue.title.to_lowercase().contains(needle)
                || issue.repo_full_name.to_lowercase().contains(needle)
                || num_token.contains(needle)
                || issue.number.to_string() == *needle
                || issue
                    .labels
                    .iter()
                    .any(|l| l.name.to_lowercase().contains(needle))
                || issue
                    .assignees
                    .iter()
                    .any(|a| a.login.to_lowercase().contains(needle));
            if !matches {
                continue;
            }
        }
        if filter.unassigned && !issue.assignees.is_empty() {
            continue;
        }
        let is_mentioned = mention_handle.as_deref().is_some_and(|handle| {
            issue.title.to_lowercase().contains(handle)
                || issue.body.to_lowercase().contains(handle)
                || mentioned_ids.contains(&issue.id)
        });
        let is_participated =
            current_user_lower.is_some() && participated_ids.contains(&issue.id);

        if let Some(ref wanted_assignee) = assignee_lower {
            let assigned_match = issue
                .assignees
                .iter()
                .any(|a| a.login.to_lowercase() == *wanted_assignee);
            let thread_match = filter.include_participated
                && current_user_lower.as_deref() == Some(wanted_assignee.as_str())
                && (is_mentioned || is_participated);
            if !assigned_match && !thread_match {
                continue;
            }
        }
        if !required_labels.is_empty() {
            let all_match = required_labels.iter().all(|wanted| {
                issue
                    .labels
                    .iter()
                    .any(|l| l.name.to_lowercase() == *wanted)
            });
            if !all_match {
                continue;
            }
        }

        // Compute quick-view predicates once so view_counts and returned issues are guaranteed exact.
        let is_my_issue = current_user_lower.as_deref().is_some_and(|user| {
            issue
                .author_login
                .as_deref()
                .is_some_and(|a| a.eq_ignore_ascii_case(user))
        });
        let is_assigned = current_user_lower.as_deref().is_some_and(|user| {
            issue
                .assignees
                .iter()
                .any(|a| a.login.eq_ignore_ascii_case(user))
        });
        let is_mention = is_mentioned || is_participated;

        view_counts.board += 1;
        if is_my_issue {
            view_counts.my_issues += 1;
        }
        if is_assigned {
            view_counts.assigned += 1;
        }
        if is_mention {
            view_counts.mentions += 1;
        }

        let keep = match filter.quick_view {
            QuickView::Board => true,
            QuickView::MyIssues => is_my_issue,
            QuickView::Assigned => is_assigned,
            QuickView::Mentions => is_mention,
        };
        if !keep {
            continue;
        }

        issues.push(issue);
    }

    let mut recent_comments: std::collections::HashMap<String, Vec<IssueComment>> =
        std::collections::HashMap::new();
    // Seek through idx_comments_issue only for the visible cards.
    let ids: Vec<_> = issues.iter().map(|issue| &issue.id).collect();
    let mut stmt=conn.prepare("SELECT c.issue_id,c.id,c.author_login,c.author_avatar_url,c.body,c.created_at,c.updated_at
        FROM json_each(?1) AS visible CROSS JOIN issue_comments c
        WHERE c.rowid IN (SELECT rowid FROM issue_comments WHERE issue_id=visible.value ORDER BY created_at DESC LIMIT 3)
        ORDER BY c.created_at")?;
    let rows = stmt.query_map([serde_json::to_string(&ids)?], |row| {
        Ok((
            row.get::<_, String>(0)?,
            IssueComment {
                id: row.get(1)?,
                author_login: row.get(2)?,
                author_avatar_url: row.get(3)?,
                body: row.get(4)?,
                created_at: row.get(5)?,
                updated_at: row.get(6)?,
            },
        ))
    })?;
    for row in rows {
        let (id, comment) = row?;
        recent_comments.entry(id).or_default().push(comment);
    }
    let mut participated_issue_ids: Vec<String> = participated_ids.into_iter().collect();
    participated_issue_ids.sort();
    Ok(BoardSnapshot {
        recent_comments,
        repositories,
        projects,
        columns,
        issues,
        pinned_issue_ids,
        participated_issue_ids,
        hidden_issue_count,
        sync_config,
        sync_status,
        current_user,
        view_counts,
    })
}

// ---------------------------------------------------------------------------
// Issue Comments & Detail
// ---------------------------------------------------------------------------

fn upsert_issue_comments(
    conn: &Connection,
    issue_id: &str,
    comments: &[IssueComment],
) -> AppResult<()> {
    let protected = outbox::pending_comment_mutations(conn)?;
    for c in comments {
        if protected.contains(&c.id) {
            if let Some(ref avatar) = c.author_avatar_url {
                conn.execute(
                    "UPDATE issue_comments SET author_avatar_url = ?1 WHERE id = ?2",
                    params![avatar, c.id],
                )?;
            }
            continue;
        }
        conn.execute(
            "INSERT INTO issue_comments (id, issue_id, author_login, author_avatar_url, body, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET
                body = excluded.body,
                updated_at = excluded.updated_at,
                author_avatar_url = COALESCE(excluded.author_avatar_url, issue_comments.author_avatar_url)",
            params![
                c.id,
                issue_id,
                c.author_login,
                c.author_avatar_url,
                c.body,
                c.created_at,
                c.updated_at,
            ],
        )?;
    }
    Ok(())
}

/// Persists a confirmed `UPDATE_COMMENT` response unless a newer edit is already queued.
pub fn save_confirmed_comment_update(
    conn: &Connection,
    issue_id: &str,
    comment: &IssueComment,
    completed_job_id: i64,
) -> AppResult<()> {
    if outbox::has_other_pending_comment_update(conn, &comment.id, completed_job_id)? {
        if let Some(ref avatar) = comment.author_avatar_url {
            conn.execute(
                "UPDATE issue_comments SET author_avatar_url = ?1 WHERE id = ?2",
                params![avatar, comment.id],
            )?;
        }
        return Ok(());
    }
    conn.execute(
        "INSERT INTO issue_comments (id, issue_id, author_login, author_avatar_url, body, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(id) DO UPDATE SET
            body = excluded.body,
            updated_at = excluded.updated_at,
            author_avatar_url = COALESCE(excluded.author_avatar_url, issue_comments.author_avatar_url)",
        params![
            comment.id,
            issue_id,
            comment.author_login,
            comment.author_avatar_url,
            comment.body,
            comment.created_at,
            comment.updated_at,
        ],
    )?;
    Ok(())
}

/// Reconciles the complete remote comment list for an issue: upserts remote comments
/// (preserving pending local edits), removes deleted remote comments, and aligns `comments_count`.
pub fn sync_full_remote_comments(
    conn: &Connection,
    issue_id: &str,
    comments: &[IssueComment],
) -> AppResult<bool> {
    let protected = outbox::pending_comment_mutations(conn)?;
    upsert_issue_comments(conn, issue_id, comments)?;

    let remote_ids: HashSet<&str> = comments.iter().map(|c| c.id.as_str()).collect();
    let existing_remote_ids: Vec<String> = {
        let mut stmt = conn.prepare(
            "SELECT id FROM issue_comments WHERE issue_id = ?1 AND id NOT LIKE 'local-comment-%'",
        )?;
        let rows = stmt.query_map([issue_id], |row| row.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    let mut deleted = 0usize;
    for id in existing_remote_ids {
        if !remote_ids.contains(id.as_str()) && !protected.contains(&id) {
            deleted += conn.execute("DELETE FROM issue_comments WHERE id = ?1", [&id])?;
        }
    }

    let local_pending_count: u32 = conn.query_row(
        "SELECT COUNT(*) FROM issue_comments WHERE issue_id = ?1 AND id LIKE 'local-comment-%'",
        [issue_id],
        |row| row.get(0),
    )?;
    let total = comments.len() as u32 + local_pending_count;
    let changed = conn.execute(
        "UPDATE issues SET comments_count = ?1,
            seen_comments_count = MIN(COALESCE(seen_comments_count, ?1), ?1)
         WHERE id = ?2 AND comments_count != ?1",
        params![total, issue_id],
    )?;
    Ok(deleted > 0 || changed > 0)
}

/// Optimistically updates a cached comment body locally.
/// If editing an unsynced `local-comment-*` with a `PENDING` `ADD_COMMENT` job, updates that
/// job's payload in place and returns `None`; otherwise returns an `UpdateCommentPayload` to enqueue.
pub fn update_issue_comment_local(
    conn: &Connection,
    issue_id: &str,
    comment_id: &str,
    new_body: &str,
) -> AppResult<(IssueComment, Option<UpdateCommentPayload>)> {
    let trimmed = new_body.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput(
            "Comment body cannot be empty".to_string(),
        ));
    }
    let issue = get_issue_by_id(conn, issue_id)?;
    let existing = conn
        .query_row(
            "SELECT id, author_login, author_avatar_url, body, created_at, updated_at
             FROM issue_comments
             WHERE id = ?1 AND issue_id = ?2",
            params![comment_id, issue_id],
            |row| {
                Ok(IssueComment {
                    id: row.get(0)?,
                    author_login: row.get(1)?,
                    author_avatar_url: row.get(2)?,
                    body: row.get(3)?,
                    created_at: row.get(4)?,
                    updated_at: row.get(5)?,
                })
            },
        )
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("Comment {comment_id}")))?;

    let now = Utc::now().to_rfc3339();
    conn.execute(
        "UPDATE issue_comments SET body = ?1, updated_at = ?2 WHERE id = ?3 AND issue_id = ?4",
        params![trimmed, now, comment_id, issue_id],
    )?;

    let updated_comment = IssueComment {
        body: trimmed.to_string(),
        updated_at: now,
        ..existing.clone()
    };

    if comment_id.starts_with("local-comment-") {
        let merged = conn.execute(
            "UPDATE sync_outbox
             SET payload_json = json_set(payload_json, '$.body', ?1)
             WHERE status = ?2
               AND action_type = ?3
               AND json_extract(payload_json, '$.localCommentId') = ?4",
            params![
                trimmed,
                outbox::STATUS_PENDING,
                outbox::ACTION_ADD_COMMENT,
                comment_id
            ],
        )?;
        if merged > 0 {
            return Ok((updated_comment, None));
        }
    }

    Ok((
        updated_comment,
        Some(UpdateCommentPayload {
            issue_id: issue.id,
            repo_full_name: issue.repo_full_name,
            issue_number: issue.number,
            comment_id: existing.id,
            previous_body: existing.body,
            previous_updated_at: existing.updated_at,
            body: trimmed.to_string(),
        }),
    ))
}

/// Cache remote comments without counting them as new posts. A partial page alone
/// cannot establish the total, and GitHub does not include pending local replies.
pub fn cache_remote_comments(
    conn: &Connection,
    issue_id: &str,
    comments: &[IssueComment],
    total: Option<u32>,
) -> AppResult<bool> {
    upsert_issue_comments(conn, issue_id, comments)?;
    let Some(total) = total else {
        return Ok(false);
    };
    let changed = conn.execute(
        "UPDATE issues SET comments_count = ?1,
            seen_comments_count = MIN(COALESCE(seen_comments_count, ?1), ?1)
         WHERE id = ?2 AND comments_count != ?1
           AND NOT EXISTS (SELECT 1 FROM issue_comments
                           WHERE issue_id = ?2 AND id LIKE 'local-comment-%')",
        params![total, issue_id],
    )?;
    Ok(changed > 0)
}

/// Replace an already-counted optimistic reply with its GitHub counterpart,
/// migrating any queued `UPDATE_COMMENT` jobs referencing `local_id` to the remote ID.
pub fn confirm_issue_comment(
    conn: &Connection,
    issue_id: &str,
    local_id: &str,
    comment: &IssueComment,
) -> AppResult<()> {
    let tx = conn.unchecked_transaction()?;
    let pending_edits = outbox::pending_comment_mutations(&tx)?;
    let has_pending_edit = pending_edits.contains(local_id);

    let local_state: Option<(String, String)> = if has_pending_edit {
        tx.query_row(
            "SELECT body, updated_at FROM issue_comments WHERE id = ?1 AND issue_id = ?2",
            params![local_id, issue_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
    } else {
        None
    };

    if has_pending_edit {
        // Point the earliest queued edit's rollback snapshot at the real remote comment.
        tx.execute(
            "UPDATE sync_outbox
             SET payload_json = json_set(payload_json, '$.previousBody', ?1, '$.previousUpdatedAt', ?2)
             WHERE id = (
                 SELECT id FROM sync_outbox
                 WHERE status IN (?3, ?4)
                   AND action_type = ?5
                   AND json_extract(payload_json, '$.commentId') = ?6
                 ORDER BY id ASC
                 LIMIT 1
             )",
            params![
                comment.body,
                comment.updated_at,
                outbox::STATUS_PENDING,
                outbox::STATUS_IN_FLIGHT,
                outbox::ACTION_UPDATE_COMMENT,
                local_id
            ],
        )?;
        tx.execute(
            "UPDATE sync_outbox
             SET payload_json = json_set(payload_json, '$.commentId', ?1)
             WHERE status IN (?2, ?3)
               AND action_type = ?4
               AND json_extract(payload_json, '$.commentId') = ?5",
            params![
                comment.id,
                outbox::STATUS_PENDING,
                outbox::STATUS_IN_FLIGHT,
                outbox::ACTION_UPDATE_COMMENT,
                local_id
            ],
        )?;
    }

    tx.execute(
        "DELETE FROM issue_comments WHERE id = ?1 AND issue_id = ?2",
        params![local_id, issue_id],
    )?;

    if let Some((local_body, local_updated_at)) = local_state {
        tx.execute(
            "INSERT INTO issue_comments (id, issue_id, author_login, author_avatar_url, body, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET
                body = excluded.body,
                updated_at = excluded.updated_at,
                author_avatar_url = COALESCE(excluded.author_avatar_url, issue_comments.author_avatar_url)",
            params![
                comment.id,
                issue_id,
                comment.author_login,
                comment.author_avatar_url,
                local_body,
                comment.created_at,
                local_updated_at,
            ],
        )?;
    } else {
        upsert_issue_comments(&tx, issue_id, std::slice::from_ref(comment))?;
    }
    tx.commit()?;
    Ok(())
}

pub fn insert_issue_comment(
    conn: &Connection,
    issue_id: &str,
    comment: &IssueComment,
) -> AppResult<()> {
    upsert_issue_comments(conn, issue_id, std::slice::from_ref(comment))?;
    // Self-posted comments increment both total and seen counts so they never trigger an unread badge.
    conn.execute(
        "UPDATE issues
         SET comments_count = comments_count + 1,
             seen_comments_count = COALESCE(seen_comments_count, comments_count) + 1
         WHERE id = ?1",
        [issue_id],
    )?;
    Ok(())
}

/// Marks an issue's comments as seen (optionally syncing `comments_count` with a freshly fetched count).
/// Returns `true` if unread comment state changed.
pub fn mark_issue_comments_read(
    conn: &Connection,
    issue_id: &str,
    known_count: Option<u32>,
) -> AppResult<bool> {
    let current: Option<(u32, Option<u32>)> = conn
        .query_row(
            "SELECT comments_count, seen_comments_count FROM issues WHERE id = ?1",
            [issue_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;

    let Some((existing_count, existing_seen)) = current else {
        return Ok(false);
    };

    let target_count = match known_count {
        Some(c) => existing_count.max(c),
        None => existing_count,
    };

    let changed = existing_count != target_count || existing_seen != Some(target_count);
    if changed {
        conn.execute(
            "UPDATE issues SET comments_count = ?1, seen_comments_count = ?1 WHERE id = ?2",
            params![target_count, issue_id],
        )?;
    }
    Ok(changed)
}

pub fn list_issue_comments(conn: &Connection, issue_id: &str) -> AppResult<Vec<IssueComment>> {
    let mut stmt = conn.prepare(
        "SELECT id, author_login, author_avatar_url, body, created_at, updated_at
         FROM issue_comments
         WHERE issue_id = ?1
         ORDER BY created_at ASC",
    )?;
    let rows = stmt.query_map([issue_id], |row| {
        Ok(IssueComment {
            id: row.get(0)?,
            author_login: row.get(1)?,
            author_avatar_url: row.get(2)?,
            body: row.get(3)?,
            created_at: row.get(4)?,
            updated_at: row.get(5)?,
        })
    })?;
    let mut out = Vec::new();
    for r in rows {
        out.push(r?);
    }
    Ok(out)
}

pub fn get_issue_detail(conn: &Connection, issue_id: &str) -> AppResult<IssueDetail> {
    let issue = get_issue_by_id(conn, issue_id)?;
    let comments = list_issue_comments(conn, issue_id)?;
    Ok(IssueDetail { issue, comments })
}

// ---------------------------------------------------------------------------
// Optimistic Local Mutations
// ---------------------------------------------------------------------------

/// Moves an issue to `target_column_id` locally and returns its previous `(column_id, labels)` for rollback.
pub fn move_issue_column(
    conn: &Connection,
    issue_id: &str,
    target_column_id: &str,
) -> AppResult<(Option<String>, Vec<IssueLabel>)> {
    let target_col = get_column_by_id(conn, target_column_id)?;
    let existing = get_issue_by_id(conn, issue_id)?;
    let prev_column_id = existing.column_id.clone();
    let prev_labels = existing.labels.clone();

    // Update any local `status:*` label optimistically to reflect the move immediately.
    let mut labels = existing.labels;
    if let Some(ref mapped) = target_col.mapped_label {
        labels.retain(|l| !l.name.to_lowercase().starts_with("status:"));
        labels.push(IssueLabel {
            name: mapped.clone(),
            color: "1f6feb".to_string(),
            description: None,
        });
    }
    let labels_json = serde_json::to_string(&labels)?;
    let now = Utc::now().to_rfc3339();

    let updated = conn.execute(
        "UPDATE issues
         SET column_id = ?1, labels_json = ?2, updated_at = ?3
         WHERE id = ?4",
        params![target_column_id, labels_json, now, issue_id],
    )?;

    if updated == 0 {
        return Err(AppError::NotFound(format!("Issue {issue_id}")));
    }

    Ok((prev_column_id, prev_labels))
}

pub fn pin_issue(conn: &Connection, issue_id: &str) -> AppResult<()> {
    // Verify issue exists first.
    let _ = get_issue_by_id(conn, issue_id)?;
    let next_pos: i32 = conn.query_row(
        "SELECT COALESCE(MAX(position), -1) + 1 FROM pinned_items",
        [],
        |row| row.get(0),
    )?;
    let now = Utc::now().to_rfc3339();
    conn.execute(
        "INSERT OR IGNORE INTO pinned_items (issue_id, position, pinned_at) VALUES (?1, ?2, ?3)",
        params![issue_id, next_pos, now],
    )?;
    Ok(())
}

pub fn unpin_issue(conn: &Connection, issue_id: &str) -> AppResult<()> {
    conn.execute("DELETE FROM pinned_items WHERE issue_id = ?1", [issue_id])?;
    Ok(())
}

pub fn hide_issue(conn: &Connection, issue_id: &str) -> AppResult<()> {
    let _ = get_issue_by_id(conn, issue_id)?;
    let now = Utc::now().to_rfc3339();
    conn.execute(
        "INSERT OR REPLACE INTO hidden_issues (issue_id, hidden_at) VALUES (?1, ?2)",
        params![issue_id, now],
    )?;
    Ok(())
}

pub fn unhide_issue(conn: &Connection, issue_id: &str) -> AppResult<()> {
    conn.execute("DELETE FROM hidden_issues WHERE issue_id = ?1", [issue_id])?;
    Ok(())
}

pub fn list_hidden_issues(conn: &Connection) -> AppResult<Vec<Issue>> {
    let mut stmt = conn.prepare(
        "SELECT i.id, i.repo_id, r.full_name, i.number, i.title, i.body, i.state,
                i.column_id, i.project_item_id, i.parent_issue_id, i.author_login,
                i.assignees_json, i.labels_json, i.linked_prs_json, i.dependencies_json,
                i.html_url, i.created_at, i.updated_at,
                EXISTS(SELECT 1 FROM pinned_items p WHERE p.issue_id = i.id),
                1,
                i.comments_count, i.seen_comments_count, i.author_avatar_url
         FROM hidden_issues h
         INNER JOIN issues i ON i.id = h.issue_id
         INNER JOIN repositories r ON r.id = i.repo_id
         WHERE i.state = 'OPEN'
         ORDER BY h.hidden_at DESC",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(RawIssueRow {
            id: row.get(0)?,
            repo_id: row.get(1)?,
            repo_full_name: row.get(2)?,
            number: row.get(3)?,
            title: row.get(4)?,
            body: row.get(5)?,
            state: row.get(6)?,
            column_id: row.get(7)?,
            project_item_id: row.get(8)?,
            parent_issue_id: row.get(9)?,
            author_avatar_url: row.get(22)?,
            author_login: row.get(10)?,
            assignees_json: row.get(11)?,
            labels_json: row.get(12)?,
            linked_prs_json: row.get(13)?,
            dependencies_json: row.get(14)?,
            html_url: row.get(15)?,
            created_at: row.get(16)?,
            updated_at: row.get(17)?,
            is_pinned: row.get::<_, i64>(18)? != 0,
            is_hidden: row.get::<_, i64>(19)? != 0,
            comments_count: row.get::<_, u32>(20)?,
            seen_comments_count: row.get::<_, Option<u32>>(21)?,
        })
    })?;

    let mut out = Vec::new();
    for item in rows {
        out.push(raw_row_to_issue(item?, Vec::new()));
    }
    Ok(out)
}

/// Inserts an optimistic local issue row before pushing to GitHub via the outbox.
pub fn create_issue_local(
    conn: &Connection,
    input: &CreateIssueInput,
    author_login: Option<&str>,
) -> AppResult<Issue> {
    if input.title.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "Issue title cannot be empty".to_string(),
        ));
    }
    let repo = get_repository_by_id(conn, &input.repo_id)?;

    // Generate a temporary negative number unique within this repo until GitHub assigns the real number.
    let min_num: i64 = conn.query_row(
        "SELECT COALESCE(MIN(number), 0) FROM issues WHERE repo_id = ?1",
        [&repo.id],
        |row| row.get(0),
    )?;
    let temp_number = if min_num <= 0 { min_num - 1 } else { -1 };

    let local_id = format!("local-issue-{}", Uuid::new_v4());
    let now = Utc::now().to_rfc3339();

    // Ensure column_id is valid if provided, or default to first column.
    let column_id = match &input.column_id {
        Some(cid) => {
            let _ = get_column_by_id(conn, cid)?;
            Some(cid.clone())
        }
        None => {
            let cfg = load_sync_config(conn)?;
            let cols = list_columns_for_board(conn, active_board_id(&cfg))?;
            cols.first().map(|c| c.id.clone())
        }
    };

    let mut label_names = input.labels.clone();
    if let Some(ref cid) = column_id {
        if let Ok(col) = get_column_by_id(conn, cid) {
            if let Some(mapped) = col.mapped_label {
                if !label_names.iter().any(|l| l.eq_ignore_ascii_case(&mapped)) {
                    label_names.push(mapped);
                }
            }
        }
    }

    let labels: Vec<IssueLabel> = label_names
        .into_iter()
        .map(|name| IssueLabel {
            name,
            color: "30363d".to_string(),
            description: None,
        })
        .collect();

    let assignees: Vec<UserRef> = input
        .assignees
        .iter()
        .map(|login| UserRef {
            login: login.clone(),
            avatar_url: None,
        })
        .collect();

    let issue = Issue {
        id: local_id,
        repo_id: repo.id.clone(),
        repo_full_name: repo.full_name.clone(),
        number: temp_number,
        title: input.title.trim().to_string(),
        body: input.body.clone(),
        state: IssueState::Open,
        column_id,
        project_item_id: None,
        parent_issue_id: None,
        author_avatar_url: None,
        author_login: author_login.map(ToOwned::to_owned),
        assignees,
        labels,
        linked_prs: Vec::new(),
        sub_issues: Vec::new(),
        dependencies: IssueDependencies::default(),
        html_url: format!("https://github.com/{}/issues", repo.full_name),
        created_at: now.clone(),
        updated_at: now,
        is_pinned: false,
        is_hidden: false,
        comments_count: 0,
        new_comments_count: 0,
        has_new_comments: false,
    };

    upsert_issue(conn, &issue)?;
    Ok(issue)
}

/// Applies an optimistic local patch to an existing issue and returns both the updated issue
/// and an `UpdateIssuePayload` containing the previous values for rollback.
pub fn update_issue_local(
    conn: &Connection,
    issue_id: &str,
    patch: &IssuePatch,
) -> AppResult<(Issue, UpdateIssuePayload)> {
    let existing = get_issue_by_id(conn, issue_id)?;

    let rollback_payload = UpdateIssuePayload {
        issue_id: existing.id.clone(),
        repo_full_name: existing.repo_full_name.clone(),
        issue_number: existing.number,
        previous_title: existing.title.clone(),
        previous_body: existing.body.clone(),
        previous_state: existing.state,
        previous_column_id: existing.column_id.clone(),
        previous_labels: existing.labels.clone(),
        previous_assignees: existing.assignees.clone(),
        patch: patch.clone(),
    };

    let new_title = patch.title.clone().unwrap_or(existing.title);
    let new_body = patch.body.clone().unwrap_or(existing.body);
    let new_state = patch.state.unwrap_or(existing.state);

    let new_labels: Vec<IssueLabel> = match &patch.labels {
        Some(names) => names
            .iter()
            .map(|name| {
                existing
                    .labels
                    .iter()
                    .find(|l| l.name.eq_ignore_ascii_case(name))
                    .cloned()
                    .unwrap_or_else(|| IssueLabel {
                        name: name.clone(),
                        color: "30363d".to_string(),
                        description: None,
                    })
            })
            .collect(),
        None => existing.labels,
    };

    let new_column_id = if let Some(ref cid) = patch.column_id {
        let _ = get_column_by_id(conn, cid)?;
        Some(cid.clone())
    } else if new_state == IssueState::Open {
        let cfg = load_sync_config(conn)?;
        let board_id = active_board_id(&cfg);
        let mut active_cols = list_columns_for_board(conn, board_id)?;
        if active_cols.is_empty() && board_id != DEFAULT_LABEL_BOARD_ID {
            active_cols = list_columns_for_board(conn, DEFAULT_LABEL_BOARD_ID)?;
        }
        let existing_valid = existing
            .column_id
            .as_deref()
            .is_some_and(|cid| active_cols.iter().any(|c| c.id == cid));
        if existing_valid {
            existing.column_id
        } else {
            crate::sync::labels::resolve_column_for_labels(&new_labels, &active_cols)
                .or(existing.column_id)
        }
    } else {
        existing.column_id
    };

    let new_assignees = match &patch.assignees {
        Some(logins) => logins
            .iter()
            .map(|login| {
                existing
                    .assignees
                    .iter()
                    .find(|a| a.login.eq_ignore_ascii_case(login))
                    .cloned()
                    .unwrap_or_else(|| UserRef {
                        login: login.clone(),
                        avatar_url: None,
                    })
            })
            .collect(),
        None => existing.assignees,
    };

    let now = Utc::now().to_rfc3339();
    let labels_json = serde_json::to_string(&new_labels)?;
    let assignees_json = serde_json::to_string(&new_assignees)?;

    conn.execute(
        "UPDATE issues
         SET title = ?1, body = ?2, state = ?3, column_id = ?4,
             labels_json = ?5, assignees_json = ?6, updated_at = ?7
         WHERE id = ?8",
        params![
            new_title,
            new_body,
            new_state.as_str(),
            new_column_id,
            labels_json,
            assignees_json,
            now,
            issue_id,
        ],
    )?;

    let updated = get_issue_by_id(conn, issue_id)?;
    Ok((updated, rollback_payload))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    fn seed_repo(conn: &Connection) -> Repository {
        let repo = Repository {
            id: "R_kgDO1".to_string(),
            owner: "Utopiaspace".to_string(),
            name: "sales-module".to_string(),
            full_name: "Utopiaspace/sales-module".to_string(),
            is_hidden: false,
            open_issue_count: 0,
            last_synced_at: None,
        };
        upsert_repository(conn, &repo, Some("W/\"etag-1\"")).unwrap();
        repo
    }

    #[test]
    fn creation_migrates_pending_comments_and_job_identity() {
        let db = Database::open_in_memory().unwrap();
        db.transaction(|conn|{
            let repo=seed_repo(conn);
            let local=make_remote_issue(RemoteIssue {
id: "local-issue-a",
repo_id: &repo.id,
repo_full_name: &repo.full_name,
number: -1,
title: "draft",
body: "",
state: IssueState::Open,
column_id: Some("col-todo"),
author: None,
assignees: &[],
labels: &[],
});
            upsert_issue(conn,&local)?;
            conn.execute("INSERT INTO issue_comments(id,issue_id,author_login,body,created_at,updated_at) VALUES('local-comment-a',?1,'user','pending','now','now')",[&local.id])?;
            outbox::enqueue(conn,outbox::ACTION_ADD_COMMENT,&serde_json::json!({"issueId":local.id,"issueNumber":-1,"body":"pending","repoFullName":repo.full_name}))?;
            let remote=Issue{id:"remote".into(),number:15,..local.clone()};
            replace_local_issue(conn,&local.id,&remote)?;
            assert_eq!(list_issue_comments(conn,"remote")?.len(),1);
            let job=outbox::claim_next_pending(conn)?.unwrap();
            let payload:serde_json::Value=serde_json::from_str(&job.payload_json)?;
            assert_eq!(payload["issueId"],"remote");
            assert_eq!(payload["issueNumber"],15);
            Ok(())
        }).unwrap();
    }

    #[test]
    fn sync_cache_preserves_avatars_and_refreshes_changed_issues() {
        let db = Database::open_in_memory().unwrap();
        db.with_conn(|conn| {
            let repo = seed_repo(conn);
            assert_eq!(
                repository_etags(conn)?[&repo.id],
                get_repository_etag(conn, &repo.id)?.unwrap()
            );
            let mut issue = make_remote_issue(RemoteIssue {
                id: "i1",
                repo_id: &repo.id,
                repo_full_name: &repo.full_name,
                number: 1,
                title: "test",
                body: "",
                state: IssueState::Open,
                column_id: None,
                author: Some("alice"),
                assignees: &[],
                labels: &[],
            });
            issue.author_avatar_url = Some("https://avatars.githubusercontent.com/u/1".into());
            upsert_issues_batch(conn, &[issue.clone()])?;
            assert_eq!(
                get_issue_by_id(conn, "i1")?.author_avatar_url,
                issue.author_avatar_url
            );
            assert_eq!(issues_due_for_enrichment(conn, 1)?, vec!["i1"]);
            conn.execute("UPDATE issues SET enriched_at = datetime('now')", [])?;
            upsert_issues_batch(conn, &[issue.clone()])?;
            assert!(issues_due_for_enrichment(conn, 1)?.is_empty());
            issue.updated_at = "2030-01-01T00:00:00Z".into();
            upsert_issues_batch(conn, &[issue])?;
            assert_eq!(issues_due_for_enrichment(conn, 1)?, vec!["i1"]);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn optimistic_move_column_and_pinning_work() {
        let db = Database::open_in_memory().unwrap();
        db.with_conn(|conn| {
            let repo = seed_repo(conn);
            let issue = create_issue_local(
                conn,
                &CreateIssueInput {
                    repo_id: repo.id.clone(),
                    title: "Implement OAuth device flow".to_string(),
                    body: "Details here".to_string(),
                    column_id: Some("col-todo".to_string()),
                    labels: vec!["auth".to_string()],
                    assignees: vec!["alice".to_string()],
                },
                Some("alice"),
            )?;

            assert_eq!(issue.column_id.as_deref(), Some("col-todo"));
            assert!(!issue.is_pinned);

            // Optimistic move to In progress
            let (prev, prev_labels) = move_issue_column(conn, &issue.id, "col-in-progress")?;
            assert_eq!(prev.as_deref(), Some("col-todo"));
            assert!(prev_labels.iter().any(|l| l.name == "status:todo"));

            let moved = get_issue_by_id(conn, &issue.id)?;
            assert_eq!(moved.column_id.as_deref(), Some("col-in-progress"));
            assert!(moved.labels.iter().any(|l| l.name == "status:in-progress"));
            assert!(!moved.labels.iter().any(|l| l.name == "status:todo"));

            // Pin and unpin without changing column status
            pin_issue(conn, &issue.id)?;
            let snapshot = get_board_snapshot(
                conn,
                &BoardFilter::default(),
                SyncStatusEvent::default(),
                Some("alice".to_string()),
            )?;
            assert_eq!(snapshot.pinned_issue_ids, vec![issue.id.clone()]);
            assert!(snapshot.issues[0].is_pinned);
            assert_eq!(
                snapshot.issues[0].column_id.as_deref(),
                Some("col-in-progress")
            );

            unpin_issue(conn, &issue.id)?;
            let snapshot2 = get_board_snapshot(
                conn,
                &BoardFilter::default(),
                SyncStatusEvent::default(),
                Some("alice".to_string()),
            )?;
            assert!(snapshot2.pinned_issue_ids.is_empty());
            assert!(!snapshot2.issues[0].is_pinned);

            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn sync_config_persists_in_app_settings_and_updates_repo_visibility() {
        let db = Database::open_in_memory().unwrap();
        db.with_conn(|conn| {
            let repo1 = Repository {
                id: "R_1".to_string(),
                owner: "Utopiaspace".to_string(),
                name: "sales-module".to_string(),
                full_name: "Utopiaspace/sales-module".to_string(),
                is_hidden: false,
                open_issue_count: 0,
                last_synced_at: None,
            };
            let repo2 = Repository {
                id: "R_2".to_string(),
                owner: "Utopiaspace".to_string(),
                name: "ops-development".to_string(),
                full_name: "Utopiaspace/ops-development".to_string(),
                is_hidden: false,
                open_issue_count: 0,
                last_synced_at: None,
            };
            upsert_repository(conn, &repo1, None)?;
            upsert_repository(conn, &repo2, None)?;

            let _ = create_issue_local(
                conn,
                &CreateIssueInput {
                    repo_id: repo1.id.clone(),
                    title: "Visible issue".to_string(),
                    body: String::new(),
                    column_id: Some("col-todo".to_string()),
                    labels: vec![],
                    assignees: vec![],
                },
                Some("alice"),
            )?;
            let _ = create_issue_local(
                conn,
                &CreateIssueInput {
                    repo_id: repo2.id.clone(),
                    title: "Hidden repo issue".to_string(),
                    body: String::new(),
                    column_id: Some("col-todo".to_string()),
                    labels: vec![],
                    assignees: vec![],
                },
                Some("alice"),
            )?;

            // Tracking only R_1 marks R_2 as hidden and keeps R_1 visible.
            let cfg = SyncConfig {
                mode: SyncMode::Hybrid,
                active_project_id: Some("PVT_123".to_string()),
                poll_interval_secs: 30,
                tracking_mode: Default::default(),
                tracked_repo_ids: vec!["R_1".to_string()],
            };
            save_sync_config(conn, &cfg)?;
            let loaded = load_sync_config(conn)?;
            assert_eq!(loaded.mode, SyncMode::Hybrid);
            assert_eq!(loaded.active_project_id.as_deref(), Some("PVT_123"));
            assert_eq!(loaded.poll_interval_secs, 30);
            assert_eq!(loaded.tracked_repo_ids, vec!["R_1".to_string()]);

            assert!(!get_repository_by_id(conn, "R_1")?.is_hidden);
            assert!(get_repository_by_id(conn, "R_2")?.is_hidden);

            // Snapshot returns ALL repositories (so Sidebar/Settings can unhide) while filtering issues.
            let snap_hidden_excluded = get_board_snapshot(
                conn,
                &BoardFilter {
                    show_hidden_repos: false,
                    ..BoardFilter::default()
                },
                SyncStatusEvent::default(),
                Some("alice".to_string()),
            )?;
            assert_eq!(snap_hidden_excluded.repositories.len(), 2);
            assert_eq!(snap_hidden_excluded.issues.len(), 1);
            assert_eq!(snap_hidden_excluded.issues[0].repo_id, "R_1");

            // Empty tracked_repo_ids leaves existing is_hidden flags untouched.
            let cfg_empty = SyncConfig {
                mode: SyncMode::Labels,
                active_project_id: None,
                poll_interval_secs: 45,
                tracking_mode: Default::default(),
                tracked_repo_ids: vec![],
            };
            save_sync_config(conn, &cfg_empty)?;
            assert!(!get_repository_by_id(conn, "R_1")?.is_hidden);
            assert!(get_repository_by_id(conn, "R_2")?.is_hidden);

            let mut legacy = serde_json::to_value(&cfg_empty)?;
            legacy.as_object_mut().unwrap().remove("trackingMode");
            assert!(!serde_json::from_value::<SyncConfig>(legacy)?.tracking_paused());

            let paused = SyncConfig {
                tracking_mode: crate::models::TrackingMode::Explicit,
                ..cfg_empty
            };
            save_sync_config(conn, &paused)?;
            assert!(load_sync_config(conn)?.tracking_paused());
            let mut discovered = get_repository_by_id(conn, "R_1")?;
            discovered.id = "R_3".into();
            discovered.name = "new".into();
            discovered.full_name = "test/new".into();
            discovered.is_hidden = false;
            upsert_repositories_batch(conn, &[discovered])?;
            assert!(list_repositories(conn, false)?.is_empty());
            save_sync_config(conn, &cfg)?;
            assert_eq!(list_repositories(conn, false)?.len(), 1);

            Ok(())
        })
        .unwrap();
    }

    struct XorShift64(u64);

    impl XorShift64 {
        fn new(seed: u64) -> Self {
            Self(seed)
        }
        fn next(&mut self) -> u64 {
            let mut x = self.0;
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            self.0 = x;
            x
        }
        fn range(&mut self, max: usize) -> usize {
            (self.next() as usize) % max
        }
        fn coin(&mut self) -> bool {
            (self.next() & 1) == 1
        }
    }

    struct RemoteIssue<'a> {
        id: &'a str,
        repo_id: &'a str,
        repo_full_name: &'a str,
        number: i64,
        title: &'a str,
        body: &'a str,
        state: IssueState,
        column_id: Option<&'a str>,
        author: Option<&'a str>,
        assignees: &'a [&'a str],
        labels: &'a [&'a str],
    }

    fn make_remote_issue(input: RemoteIssue<'_>) -> Issue {
        let RemoteIssue {
            id,
            repo_id,
            repo_full_name,
            number,
            title,
            body,
            state,
            column_id,
            author,
            assignees,
            labels,
        } = input;
        Issue {
            id: id.to_string(),
            repo_id: repo_id.to_string(),
            repo_full_name: repo_full_name.to_string(),
            number,
            title: title.to_string(),
            body: body.to_string(),
            state,
            column_id: column_id.map(ToOwned::to_owned),
            project_item_id: None,
            parent_issue_id: None,
            author_avatar_url: None,
            author_login: author.map(ToOwned::to_owned),
            assignees: assignees
                .iter()
                .map(|l| UserRef {
                    login: (*l).to_string(),
                    avatar_url: None,
                })
                .collect(),
            labels: labels
                .iter()
                .map(|l| IssueLabel {
                    name: (*l).to_string(),
                    color: "1f6feb".to_string(),
                    description: None,
                })
                .collect(),
            linked_prs: Vec::new(),
            sub_issues: Vec::new(),
            dependencies: IssueDependencies::default(),
            html_url: format!("https://github.com/{repo_full_name}/issues/{number}"),
            created_at: "2026-01-01T00:00:00Z".to_string(),
            updated_at: format!("2026-01-01T00:00:{:02}Z", (number.abs() % 59)),
            is_pinned: false,
            is_hidden: false,
            comments_count: 0,
            new_comments_count: 0,
            has_new_comments: false,
        }
    }

    #[test]
    fn prop_snapshot_always_returns_all_repos_while_filtering_hidden_issues() {
        let mut rng = XorShift64::new(0x1111_2222_3333_4444);

        for case in 0..120 {
            let db = Database::open_in_memory().unwrap();
            db.with_conn(|conn| {
                let repo_count = 2 + rng.range(5);
                let mut repos = Vec::new();
                let mut hidden_set = HashSet::new();
                for r in 0..repo_count {
                    let is_hidden = rng.coin();
                    let id = format!("R_{case}_{r}");
                    if is_hidden {
                        hidden_set.insert(id.clone());
                    }
                    repos.push(Repository {
                        id,
                        owner: "utopiabuilder".to_string(),
                        name: format!("svc-{r}"),
                        full_name: format!("utopiabuilder/svc-{r}"),
                        is_hidden,
                        open_issue_count: 0,
                        last_synced_at: None,
                    });
                }
                upsert_repositories_batch(conn, &repos)?;

                let mut issues = Vec::new();
                let mut expected_visible_issues = 0usize;
                for i in 0..10 {
                    let repo = &repos[rng.range(repos.len())];
                    if !hidden_set.contains(&repo.id) {
                        expected_visible_issues += 1;
                    }
                    issues.push(make_remote_issue(RemoteIssue {
                        id: &format!("I_{case}_{i}"),
                        repo_id: &repo.id,
                        repo_full_name: &repo.full_name,
                        number: (i + 1) as i64,
                        title: &format!("Issue {i}"),
                        body: "",
                        state: IssueState::Open,
                        column_id: Some("col-todo"),
                        author: Some("alice"),
                        assignees: &[],
                        labels: &[],
                    }));
                }
                upsert_issues_batch(conn, &issues)?;

                let snap_hide = get_board_snapshot(
                    conn,
                    &BoardFilter {
                        show_hidden_repos: false,
                        ..BoardFilter::default()
                    },
                    SyncStatusEvent::default(),
                    Some("alice".to_string()),
                )?;
                assert_eq!(snap_hide.repositories.len(), repo_count);
                assert_eq!(snap_hide.issues.len(), expected_visible_issues);
                assert!(snap_hide
                    .issues
                    .iter()
                    .all(|iss| !hidden_set.contains(&iss.repo_id)));

                let snap_show = get_board_snapshot(
                    conn,
                    &BoardFilter {
                        show_hidden_repos: true,
                        ..BoardFilter::default()
                    },
                    SyncStatusEvent::default(),
                    Some("alice".to_string()),
                )?;
                assert_eq!(snap_show.repositories.len(), repo_count);
                assert_eq!(snap_show.issues.len(), issues.len());
                Ok(())
            })
            .unwrap();
        }
    }

    #[test]
    fn prop_save_sync_config_aligns_visibility_and_preserves_empty_tracked() {
        let mut rng = XorShift64::new(0x2222_3333_4444_5555);

        let db = Database::open_in_memory().unwrap();
        db.with_conn(|conn| {
            let repo_ids: Vec<String> = (0..6).map(|i| format!("R_vis_{i}")).collect();
            let repos: Vec<Repository> = repo_ids
                .iter()
                .enumerate()
                .map(|(i, id)| Repository {
                    id: id.clone(),
                    owner: "utopiabuilder".to_string(),
                    name: format!("repo-{i}"),
                    full_name: format!("utopiabuilder/repo-{i}"),
                    is_hidden: false,
                    open_issue_count: 0,
                    last_synced_at: None,
                })
                .collect();
            upsert_repositories_batch(conn, &repos)?;

            for _ in 0..120 {
                let mut tracked = Vec::new();
                for id in &repo_ids {
                    if rng.coin() {
                        tracked.push(id.clone());
                    }
                }

                let before_hidden: HashMap<String, bool> = list_repositories(conn, true)?
                    .into_iter()
                    .map(|r| (r.id, r.is_hidden))
                    .collect();

                let cfg = SyncConfig {
                    mode: SyncMode::Labels,
                    active_project_id: None,
                    poll_interval_secs: 45,
                    tracking_mode: Default::default(),
                    tracked_repo_ids: tracked.clone(),
                };
                save_sync_config(conn, &cfg)?;

                let after_hidden: HashMap<String, bool> = list_repositories(conn, true)?
                    .into_iter()
                    .map(|r| (r.id, r.is_hidden))
                    .collect();

                if tracked.is_empty() {
                    assert_eq!(
                        after_hidden, before_hidden,
                        "empty tracked_repo_ids must preserve existing is_hidden flags"
                    );
                } else {
                    for id in &repo_ids {
                        let expected_hidden = !tracked.contains(id);
                        assert_eq!(after_hidden[id], expected_hidden);
                    }
                }
            }
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn prop_mark_missing_open_issues_closed_never_closes_local_or_pending_outbox() {
        let mut rng = XorShift64::new(0x3333_4444_5555_6666);

        for case in 0..120 {
            let db = Database::open_in_memory().unwrap();
            db.with_conn(|conn| {
                let repo = seed_repo(conn);
                let local_issue = create_issue_local(
                    conn,
                    &CreateIssueInput {
                        repo_id: repo.id.clone(),
                        title: format!("Unsynced local {case}"),
                        body: String::new(),
                        column_id: Some("col-todo".to_string()),
                        labels: vec![],
                        assignees: vec![],
                    },
                    Some("alice"),
                )?;

                let mut remote_ids = Vec::new();
                let mut pending_ids = HashSet::new();
                let mut returned_open_ids = Vec::new();

                for i in 0..6 {
                    let id = format!("I_rem_{case}_{i}");
                    let iss = make_remote_issue(RemoteIssue {
                        id: &id,
                        repo_id: &repo.id,
                        repo_full_name: &repo.full_name,
                        number: (i + 1) as i64,
                        title: &format!("Remote {i}"),
                        body: "",
                        state: IssueState::Open,
                        column_id: Some("col-todo"),
                        author: Some("alice"),
                        assignees: &[],
                        labels: &[],
                    });
                    upsert_issue(conn, &iss)?;
                    remote_ids.push(id.clone());

                    if rng.coin() {
                        returned_open_ids.push(id.clone());
                    }
                    if rng.coin() {
                        outbox::enqueue(
                            conn,
                            outbox::ACTION_MOVE_STATUS,
                            &crate::models::MoveStatusPayload {
                                issue_id: id.clone(),
                                previous_column_id: Some("col-todo".to_string()),
                                previous_labels: None,
                                target_column_id: "col-in-progress".to_string(),
                            },
                        )?;
                        pending_ids.insert(id);
                    }
                }

                mark_missing_open_issues_closed(conn, &repo.id, &returned_open_ids)?;

                // Local unsynced issue MUST remain OPEN.
                assert_eq!(
                    get_issue_by_id(conn, &local_issue.id)?.state,
                    IssueState::Open
                );

                // Every remote issue in returned_open_ids OR pending_ids MUST remain OPEN;
                // every other missing remote issue MUST be marked CLOSED.
                for id in &remote_ids {
                    let st = get_issue_by_id(conn, id)?.state;
                    if returned_open_ids.contains(id) || pending_ids.contains(id) {
                        assert_eq!(st, IssueState::Open, "protected issue {id} was closed");
                    } else {
                        assert_eq!(
                            st,
                            IssueState::Closed,
                            "missing issue {id} should be closed"
                        );
                    }
                }
                Ok(())
            })
            .unwrap();
        }
    }

    #[test]
    fn prop_pending_outbox_dominates_stale_remote_poll() {
        let mut rng = XorShift64::new(0x4444_5555_6666_7777);
        let cols = ["col-todo", "col-in-progress", "col-in-review"];

        for case in 0..120 {
            let db = Database::open_in_memory().unwrap();
            db.with_conn(|conn| {
                let repo = seed_repo(conn);
                let issue_id = format!("I_race_{case}");
                let initial_col = cols[rng.range(cols.len())];
                let local_target_col = cols[rng.range(cols.len())];
                let stale_remote_col = cols[rng.range(cols.len())];

                let initial = make_remote_issue(RemoteIssue {
                    id: &issue_id,
                    repo_id: &repo.id,
                    repo_full_name: &repo.full_name,
                    number: 42,
                    title: "Race condition test",
                    body: "body",
                    state: IssueState::Open,
                    column_id: Some(initial_col),
                    author: Some("alice"),
                    assignees: &[],
                    labels: &[],
                });
                upsert_issue(conn, &initial)?;

                let is_state_mutation = rng.coin();

                let (
                    expected_title,
                    expected_body,
                    expected_state,
                    expected_col,
                    expected_labels,
                    expected_assignees,
                ) = if is_state_mutation {
                    let target_state = if rng.coin() {
                        IssueState::Closed
                    } else {
                        IssueState::Open
                    };
                    let (updated, rollback) = update_issue_local(
                        conn,
                        &issue_id,
                        &IssuePatch {
                            title: Some(format!("Local edited title {case}")),
                            body: Some(format!("Local edited body {case}")),
                            state: Some(target_state),
                            column_id: Some(local_target_col.to_string()),
                            labels: Some(vec!["local-priority".to_string()]),
                            assignees: Some(vec!["carol".to_string()]),
                        },
                    )?;
                    outbox::enqueue(conn, outbox::ACTION_UPDATE_ISSUE, &rollback)?;
                    (
                        updated.title,
                        updated.body,
                        updated.state,
                        updated.column_id,
                        updated.labels,
                        updated.assignees,
                    )
                } else {
                    let (prev, prev_labels) = move_issue_column(conn, &issue_id, local_target_col)?;
                    outbox::enqueue(
                        conn,
                        outbox::ACTION_MOVE_STATUS,
                        &crate::models::MoveStatusPayload {
                            issue_id: issue_id.clone(),
                            previous_column_id: prev,
                            previous_labels: Some(prev_labels),
                            target_column_id: local_target_col.to_string(),
                        },
                    )?;
                    let moved = get_issue_by_id(conn, &issue_id)?;
                    (
                        moved.title,
                        moved.body,
                        moved.state,
                        moved.column_id,
                        moved.labels,
                        moved.assignees,
                    )
                };

                // Simulate a stale remote poll returning conflicting values across all 6 mutable fields.
                let stale_remote_state = if expected_state == IssueState::Open {
                    IssueState::Closed
                } else {
                    IssueState::Open
                };
                let stale = make_remote_issue(RemoteIssue {
                    id: &issue_id,
                    repo_id: &repo.id,
                    repo_full_name: &repo.full_name,
                    number: 42,
                    title: "Stale remote title",
                    body: "Stale remote body",
                    state: stale_remote_state,
                    column_id: Some(stale_remote_col),
                    author: Some("alice"),
                    assignees: &["bob"],
                    labels: &["stale-label"],
                });
                upsert_issues_batch(conn, &[stale])?;

                // Also verify targeted linked_prs enrichment never clobbers pending mutations.
                let enriched_prs = vec![LinkedPr {
                    number: 77,
                    title: "Fix PR".to_string(),
                    state: "OPEN".to_string(),
                    html_url: "https://github.com/Utopiaspace/sales-module/pull/77".to_string(),
                    ..Default::default()
                }];
                update_issue_linked_prs(conn, &issue_id, &enriched_prs)?;

                let after = get_issue_by_id(conn, &issue_id)?;
                assert_eq!(
                    after.title, expected_title,
                    "case {case}: stale poll overwrote title"
                );
                assert_eq!(
                    after.body, expected_body,
                    "case {case}: stale poll overwrote body"
                );
                assert_eq!(
                    after.state, expected_state,
                    "case {case}: stale poll overwrote state"
                );
                assert_eq!(
                    after.column_id, expected_col,
                    "case {case}: stale poll overwrote column_id"
                );
                assert_eq!(
                    after.labels, expected_labels,
                    "case {case}: stale poll overwrote labels"
                );
                assert_eq!(
                    after.assignees, expected_assignees,
                    "case {case}: stale poll overwrote assignees"
                );
                assert_eq!(after.linked_prs, enriched_prs);
                Ok(())
            })
            .unwrap();
        }
    }

    #[test]
    fn prop_view_counts_equal_individual_quick_view_counts_across_random_filters() {
        let mut rng = XorShift64::new(0x5555_6666_7777_8888);
        let users = ["alice", "bob", "carol"];
        let label_pool = ["bug", "ops", "ui", "backend"];
        let search_pool = ["", "bug", "deploy", "#3", "svc-0"];

        let db = Database::open_in_memory().unwrap();
        db.with_conn(|conn| {
            let repos = vec![
                Repository {
                    id: "R_vc_0".to_string(),
                    owner: "utopiabuilder".to_string(),
                    name: "svc-0".to_string(),
                    full_name: "utopiabuilder/svc-0".to_string(),
                    is_hidden: false,
                    open_issue_count: 0,
                    last_synced_at: None,
                },
                Repository {
                    id: "R_vc_1".to_string(),
                    owner: "utopiabuilder".to_string(),
                    name: "svc-1".to_string(),
                    full_name: "utopiabuilder/svc-1".to_string(),
                    is_hidden: true,
                    open_issue_count: 0,
                    last_synced_at: None,
                },
            ];
            upsert_repositories_batch(conn, &repos)?;

            let mut issues = Vec::new();
            let mut mentioned_cache = Vec::new();
            for i in 0..24 {
                let repo = &repos[i % 2];
                let author = users[rng.range(users.len())];
                let assignees: Vec<&str> = if rng.coin() {
                    vec![]
                } else {
                    vec![users[rng.range(users.len())]]
                };
                let labels = vec![label_pool[rng.range(label_pool.len())]];
                let title = if i % 5 == 0 {
                    format!("Deploy fix for @alice #{i}")
                } else {
                    format!("Task {i} bug")
                };
                let body = if i % 4 == 0 {
                    "Please check @bob and @alice".to_string()
                } else {
                    "Standard description".to_string()
                };
                let id = format!("I_vc_{i}");
                if i % 7 == 0 {
                    mentioned_cache.push(id.clone());
                }
                issues.push(make_remote_issue(RemoteIssue {
                    id: &id,
                    repo_id: &repo.id,
                    repo_full_name: &repo.full_name,
                    number: (i + 1) as i64,
                    title: &title,
                    body: &body,
                    state: if i % 6 == 0 {
                        IssueState::Closed
                    } else {
                        IssueState::Open
                    },
                    column_id: Some("col-todo"),
                    author: Some(author),
                    assignees: &assignees,
                    labels: &labels,
                }));
            }
            upsert_issues_batch(conn, &issues)?;
            save_mentioned_issue_ids(conn, &mentioned_cache)?;

            for _ in 0..150 {
                let current_user = if rng.range(5) == 0 {
                    None
                } else {
                    Some(users[rng.range(users.len())].to_string())
                };
                let base_filter = BoardFilter {
                    search: search_pool[rng.range(search_pool.len())].to_string(),
                    quick_view: QuickView::Board,
                    repo_ids: if rng.coin() {
                        vec![]
                    } else {
                        vec![repos[rng.range(2)].id.clone()]
                    },
                    labels: if rng.coin() {
                        vec![]
                    } else {
                        vec![label_pool[rng.range(label_pool.len())].to_string()]
                    },
                    assignee: if rng.coin() {
                        None
                    } else {
                        Some(users[rng.range(users.len())].to_string())
                    },
                    include_participated: rng.coin(),
                    unassigned: rng.coin(),
                    show_hidden_repos: rng.coin(),
                    include_closed: rng.coin(),
                };

                let snap_board = get_board_snapshot(
                    conn,
                    &BoardFilter {
                        quick_view: QuickView::Board,
                        ..base_filter.clone()
                    },
                    SyncStatusEvent::default(),
                    current_user.clone(),
                )?;
                let snap_my = get_board_snapshot(
                    conn,
                    &BoardFilter {
                        quick_view: QuickView::MyIssues,
                        ..base_filter.clone()
                    },
                    SyncStatusEvent::default(),
                    current_user.clone(),
                )?;
                let snap_assigned = get_board_snapshot(
                    conn,
                    &BoardFilter {
                        quick_view: QuickView::Assigned,
                        ..base_filter.clone()
                    },
                    SyncStatusEvent::default(),
                    current_user.clone(),
                )?;
                let snap_mentions = get_board_snapshot(
                    conn,
                    &BoardFilter {
                        quick_view: QuickView::Mentions,
                        ..base_filter.clone()
                    },
                    SyncStatusEvent::default(),
                    current_user.clone(),
                )?;

                // view_counts must be identical regardless of active quick_view, and match exact counts.
                assert_eq!(snap_board.view_counts, snap_my.view_counts);
                assert_eq!(snap_board.view_counts, snap_assigned.view_counts);
                assert_eq!(snap_board.view_counts, snap_mentions.view_counts);

                assert_eq!(snap_board.view_counts.board, snap_board.issues.len());
                assert_eq!(snap_board.view_counts.my_issues, snap_my.issues.len());
                assert_eq!(snap_board.view_counts.assigned, snap_assigned.issues.len());
                assert_eq!(snap_board.view_counts.mentions, snap_mentions.issues.len());
            }

            // Also verify reopening a closed issue without column_id restores a valid column from labels / Todo fallback.
            let closed_no_col = make_remote_issue(RemoteIssue {
                id: "I_reopen_1",
                repo_id: "R_vc_0",
                repo_full_name: "utopiabuilder/svc-0",
                number: 999,
                title: "Closed task",
                body: "",
                state: IssueState::Closed,
                column_id: None,
                author: Some("alice"),
                assignees: &[],
                labels: &["status:in-review"],
            });
            upsert_issue(conn, &closed_no_col)?;
            let (reopened, _) = update_issue_local(
                conn,
                "I_reopen_1",
                &IssuePatch {
                    state: Some(IssueState::Open),
                    ..IssuePatch::default()
                },
            )?;
            assert_eq!(reopened.state, IssueState::Open);
            assert_eq!(reopened.column_id.as_deref(), Some("col-in-review"));

            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn prop_unassigned_filter_returns_only_zero_assignee_issues() {
        let mut rng = XorShift64::new(0x6666_7777_8888_9999);
        let users = ["alice", "bob", "carol"];

        for case in 0..120 {
            let db = Database::open_in_memory().unwrap();
            db.with_conn(|conn| {
                let repo = seed_repo(conn);
                let mut issues = Vec::new();
                let mut expected_unassigned = 0usize;

                for i in 0..12 {
                    let count = rng.range(3); // 0, 1, or 2 assignees
                    let assignees: Vec<&str> =
                        (0..count).map(|_| users[rng.range(users.len())]).collect();
                    if assignees.is_empty() {
                        expected_unassigned += 1;
                    }
                    issues.push(make_remote_issue(RemoteIssue {
                        id: &format!("I_ua_{case}_{i}"),
                        repo_id: &repo.id,
                        repo_full_name: &repo.full_name,
                        number: (i + 1) as i64,
                        title: &format!("Issue {i}"),
                        body: "",
                        state: IssueState::Open,
                        column_id: Some("col-todo"),
                        author: Some("alice"),
                        assignees: &assignees,
                        labels: &[],
                    }));
                }
                upsert_issues_batch(conn, &issues)?;

                let snap = get_board_snapshot(
                    conn,
                    &BoardFilter {
                        unassigned: true,
                        ..BoardFilter::default()
                    },
                    SyncStatusEvent::default(),
                    Some("alice".to_string()),
                )?;
                assert_eq!(snap.issues.len(), expected_unassigned);
                assert!(snap.issues.iter().all(|i| i.assignees.is_empty()));
                assert_eq!(snap.view_counts.board, expected_unassigned);
                assert_eq!(snap.view_counts.assigned, 0);
                Ok(())
            })
            .unwrap();
        }
    }

    #[test]
    fn new_comment_indicator_tracks_baseline_updates_reads_and_self_comments() {
        let db = Database::open_in_memory().unwrap();
        db.with_conn(|conn| {
            let repo = seed_repo(conn);
            let mut issue = make_remote_issue(RemoteIssue {
                id: "I_comments_1",
                repo_id: &repo.id,
                repo_full_name: &repo.full_name,
                number: 42,
                title: "Track new comments",
                body: "",
                state: IssueState::Open,
                column_id: Some("col-todo"),
                author: Some("alice"),
                assignees: &[],
                labels: &[],
            });
            issue.comments_count = 3;
            upsert_issue(conn, &issue)?;

            // Initial insert seeds baseline: 3 comments, 0 new.
            let initial = get_issue_by_id(conn, &issue.id)?;
            assert_eq!(initial.comments_count, 3);
            assert_eq!(initial.new_comments_count, 0);
            assert!(!initial.has_new_comments);

            // Remote sync brings 2 new comments (total 5).
            issue.comments_count = 5;
            upsert_issue(conn, &issue)?;
            let with_new = get_issue_by_id(conn, &issue.id)?;
            assert_eq!(with_new.comments_count, 5);
            assert_eq!(with_new.new_comments_count, 2);
            assert!(with_new.has_new_comments);

            // Repeated syncs of a partial list must preserve the total and unread count.
            let remote = IssueComment {
                id: "IC_1".to_string(),
                author_login: "bob".to_string(),
                author_avatar_url: None,
                body: "Reply".to_string(),
                created_at: "2026-01-01T00:00:00Z".to_string(),
                updated_at: "2026-01-01T00:00:00Z".to_string(),
            };
            for total in [Some(5), None, Some(5)] {
                let page = std::slice::from_ref(&remote);
                assert!(!cache_remote_comments(conn, &issue.id, page, total)?);
            }
            assert_eq!(list_issue_comments(conn, &issue.id)?.len(), 1);
            assert_eq!(get_issue_by_id(conn, &issue.id)?.new_comments_count, 2);

            // Opening the issue marks comments as read.
            assert!(mark_issue_comments_read(conn, &issue.id, Some(5))?);
            let after_read = get_issue_by_id(conn, &issue.id)?;
            assert_eq!(after_read.new_comments_count, 0);
            assert!(!after_read.has_new_comments);

            // Repair an inflated cache even if the repository sync was unchanged.
            assert!(cache_remote_comments(conn, &issue.id, &[remote], Some(1))?);
            assert_eq!(get_issue_by_id(conn, &issue.id)?.comments_count, 1);
            assert!(cache_remote_comments(conn, &issue.id, &[], Some(5))?);
            assert_eq!(get_issue_by_id(conn, &issue.id)?.new_comments_count, 4);
            mark_issue_comments_read(conn, &issue.id, None)?;

            // Posting a self comment does not trigger unread badge.
            insert_issue_comment(
                conn,
                &issue.id,
                &IssueComment {
                    id: "local-comment-1".to_string(),
                    author_login: "alice".to_string(),
                    author_avatar_url: None,
                    body: "My own reply".to_string(),
                    created_at: "2026-01-01T00:00:00Z".to_string(),
                    updated_at: "2026-01-01T00:00:00Z".to_string(),
                },
            )?;
            let after_self = get_issue_by_id(conn, &issue.id)?;
            assert_eq!(after_self.comments_count, 6);
            assert!(!after_self.has_new_comments);

            // A refresh during upload, then confirmation, must still count the reply once.
            assert!(!cache_remote_comments(conn, &issue.id, &[], Some(5))?);
            let mut posted = list_issue_comments(conn, &issue.id)?
                .into_iter()
                .find(|c| c.id == "local-comment-1")
                .unwrap();
            posted.id = "IC_2".to_string();
            confirm_issue_comment(conn, &issue.id, "local-comment-1", &posted)?;
            let confirmed = get_issue_by_id(conn, &issue.id)?;
            assert_eq!(confirmed.comments_count, 6);
            assert_eq!(confirmed.new_comments_count, 0);
            let cached = list_issue_comments(conn, &issue.id)?;
            assert_eq!(cached.len(), 2);
            assert!(cached.iter().any(|c| c.id == "IC_2"));

            // If a comment is deleted on GitHub (drops to 4), seen count clamps so a later comment triggers.
            issue.comments_count = 4;
            upsert_issue(conn, &issue)?;
            issue.comments_count = 5;
            upsert_issue(conn, &issue)?;
            let after_delete_then_new = get_issue_by_id(conn, &issue.id)?;
            assert_eq!(after_delete_then_new.new_comments_count, 1);
            assert!(after_delete_then_new.has_new_comments);

            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn hide_and_unhide_issue_locally_preserves_github_state_and_pin() {
        let db = Database::open_in_memory().unwrap();
        db.with_conn(|conn| {
            let repo = seed_repo(conn);
            let issue = make_remote_issue(RemoteIssue {
                id: "I_hide_1",
                repo_id: &repo.id,
                repo_full_name: &repo.full_name,
                number: 77,
                title: "Hide me locally",
                body: "",
                state: IssueState::Open,
                column_id: Some("col-todo"),
                author: Some("alice"),
                assignees: &[],
                labels: &[],
            });
            upsert_issue(conn, &issue)?;
            pin_issue(conn, &issue.id)?;

            hide_issue(conn, &issue.id)?;

            let snap = get_board_snapshot(
                conn,
                &BoardFilter::default(),
                SyncStatusEvent::default(),
                Some("alice".to_string()),
            )?;
            assert!(snap.issues.is_empty());
            assert!(snap.pinned_issue_ids.is_empty());
            assert_eq!(snap.hidden_issue_count, 1);
            assert_eq!(snap.view_counts.board, 0);

            let hidden = list_hidden_issues(conn)?;
            assert_eq!(hidden.len(), 1);
            assert_eq!(hidden[0].id, issue.id);
            assert!(hidden[0].is_hidden);
            assert_eq!(hidden[0].state, IssueState::Open);

            unhide_issue(conn, &issue.id)?;
            let snap_restored = get_board_snapshot(
                conn,
                &BoardFilter::default(),
                SyncStatusEvent::default(),
                Some("alice".to_string()),
            )?;
            assert_eq!(snap_restored.issues.len(), 1);
            assert_eq!(snap_restored.hidden_issue_count, 0);
            assert_eq!(snap_restored.pinned_issue_ids, vec![issue.id]);

            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn upsert_issues_in_tx_works_inside_active_transaction_and_preserves_dependencies() {
        let db = Database::open_in_memory().unwrap();
        db.with_conn(|conn| {
            let repo = Repository {
                id: "R_tx_1".to_string(),
                owner: "org".to_string(),
                name: "repo".to_string(),
                full_name: "org/repo".to_string(),
                is_hidden: false,
                open_issue_count: 0,
                last_synced_at: None,
            };
            upsert_repository(conn, &repo, None)?;

            let mut issue = make_remote_issue(RemoteIssue {
                id: "I_tx_1",
                repo_id: &repo.id,
                repo_full_name: &repo.full_name,
                number: 10,
                title: "Payment API",
                body: "",
                state: IssueState::Open,
                column_id: Some("col-todo"),
                author: Some("alice"),
                assignees: &[],
                labels: &[],
            });
            issue.dependencies = IssueDependencies {
                blocks: vec![crate::models::IssueDependencyRef {
                    id: "I_tx_2".to_string(),
                    repo_full_name: "org/repo".to_string(),
                    number: 11,
                    title: "Payment UI".to_string(),
                    state: IssueState::Open,
                    html_url: "https://github.com/org/repo/issues/11".to_string(),
                }],
                blocked_by: vec![],
            };
            upsert_issue(conn, &issue)?;

            // Simulate LabelsBackend per-repo transaction calling upsert_issues_in_tx.
            let tx = Transaction::new_unchecked(conn, TransactionBehavior::Immediate)?;
            let rest_poll = make_remote_issue(RemoteIssue {
                id: "I_tx_1",
                repo_id: &repo.id,
                repo_full_name: &repo.full_name,
                number: 10,
                title: "Payment API updated",
                body: "",
                state: IssueState::Open,
                column_id: Some("col-in-progress"),
                author: Some("alice"),
                assignees: &[],
                labels: &[],
            });
            upsert_issues_in_tx(&tx, &[rest_poll])?;
            tx.commit()?;

            let loaded = get_issue_by_id(conn, "I_tx_1")?;
            assert_eq!(loaded.title, "Payment API updated");
            assert_eq!(loaded.dependencies.blocks.len(), 1);

            // Explicit update clears dependencies cleanly.
            update_issue_dependencies(conn, "I_tx_1", &IssueDependencies::default())?;
            let cleared = get_issue_by_id(conn, "I_tx_1")?;
            assert!(cleared.dependencies.blocks.is_empty());
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn apply_issue_transfer_migrates_id_preserves_pin_comments_and_clears_etags() {
        let db = Database::open_in_memory().unwrap();
        db.with_conn(|conn| {
            let src = Repository {
                id: "R_src".to_string(),
                owner: "org".to_string(),
                name: "wrong-repo".to_string(),
                full_name: "org/wrong-repo".to_string(),
                is_hidden: false,
                open_issue_count: 1,
                last_synced_at: None,
            };
            let dst = Repository {
                id: "R_dst".to_string(),
                owner: "org".to_string(),
                name: "right-repo".to_string(),
                full_name: "org/right-repo".to_string(),
                is_hidden: false,
                open_issue_count: 0,
                last_synced_at: None,
            };
            upsert_repositories_batch(conn, &[src.clone(), dst.clone()])?;
            update_repository_sync_meta(
                conn,
                &src.id,
                Some("W/\"src-etag\""),
                "2026-01-01T00:00:00Z",
            )?;
            update_repository_sync_meta(
                conn,
                &dst.id,
                Some("W/\"dst-etag\""),
                "2026-01-01T00:00:00Z",
            )?;

            let issue = make_remote_issue(RemoteIssue {
                id: "I_old_node",
                repo_id: &src.id,
                repo_full_name: &src.full_name,
                number: 5,
                title: "Created in wrong repo",
                body: "Details",
                state: IssueState::Open,
                column_id: Some("col-in-progress"),
                author: Some("alice"),
                assignees: &["alice"],
                labels: &["status:in-progress"],
            });
            upsert_issue(conn, &issue)?;
            pin_issue(conn, &issue.id)?;
            insert_issue_comment(
                conn,
                &issue.id,
                &IssueComment {
                    id: "C_1".to_string(),
                    author_login: "bob".to_string(),
                    author_avatar_url: None,
                    body: "Move this".to_string(),
                    created_at: "2026-01-02T00:00:00Z".to_string(),
                    updated_at: "2026-01-02T00:00:00Z".to_string(),
                },
            )?;
            // Simulate remote comments where only one of three is cached and two are unread.
            conn.execute(
                "UPDATE issues SET comments_count = 3, seen_comments_count = 1 WHERE id = ?1",
                [issue.id.as_str()],
            )?;

            let moved = apply_issue_transfer(
                conn,
                "I_old_node",
                "I_new_node",
                &dst.id,
                42,
                "https://github.com/org/right-repo/issues/42",
                &issue.labels,
                &issue.assignees,
                Some("col-in-progress"),
                "2026-01-03T00:00:00Z",
            )?;

            assert_eq!(moved.id, "I_new_node");
            assert_eq!(moved.repo_id, dst.id);
            assert_eq!(moved.repo_full_name, "org/right-repo");
            assert_eq!(moved.number, 42);
            assert!(moved.is_pinned);
            assert_eq!(moved.labels.len(), 1);
            assert_eq!(moved.labels[0].name, "status:in-progress");
            assert_eq!(moved.column_id.as_deref(), Some("col-in-progress"));
            assert!(get_issue_by_id(conn, "I_old_node").is_err());
            assert_eq!(list_issue_comments(conn, "I_new_node")?.len(), 1);
            assert_eq!(moved.comments_count, 3);
            assert_eq!(moved.new_comments_count, 2);
            assert_eq!(get_repository_etag(conn, &src.id)?, None);
            assert_eq!(get_repository_etag(conn, &dst.id)?, None);

            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn record_cross_owner_transfer_closes_original_and_migrates_pin() {
        let db = Database::open_in_memory().unwrap();
        db.with_conn(|conn| {
            let src = Repository {
                id: "R_org_a".to_string(),
                owner: "org-a".to_string(),
                name: "wrong-repo".to_string(),
                full_name: "org-a/wrong-repo".to_string(),
                is_hidden: false,
                open_issue_count: 1,
                last_synced_at: None,
            };
            let dst = Repository {
                id: "R_org_b".to_string(),
                owner: "org-b".to_string(),
                name: "right-repo".to_string(),
                full_name: "org-b/right-repo".to_string(),
                is_hidden: false,
                open_issue_count: 0,
                last_synced_at: None,
            };
            upsert_repositories_batch(conn, &[src.clone(), dst.clone()])?;

            let original = make_remote_issue(RemoteIssue {
                id: "I_orig",
                repo_id: &src.id,
                repo_full_name: &src.full_name,
                number: 7,
                title: "Wrong org issue",
                body: "Body",
                state: IssueState::Open,
                column_id: Some("col-todo"),
                author: Some("alice"),
                assignees: &[],
                labels: &["status:todo"],
            });
            upsert_issue(conn, &original)?;
            pin_issue(conn, &original.id)?;

            let created = make_remote_issue(RemoteIssue {
                id: "I_dest_new",
                repo_id: &dst.id,
                repo_full_name: &dst.full_name,
                number: 1,
                title: "Wrong org issue",
                body: "Body\n\n---\n_Moved from org-a/wrong-repo#7_",
                state: IssueState::Open,
                column_id: Some("col-todo"),
                author: Some("alice"),
                assignees: &[],
                labels: &["status:todo"],
            });

            let saved =
                record_cross_owner_transfer(conn, &original.id, &created, "2026-01-05T00:00:00Z")?;

            assert_eq!(saved.id, "I_dest_new");
            assert_eq!(saved.state, IssueState::Open);
            assert!(saved.is_pinned);

            let old_after = get_issue_by_id(conn, "I_orig")?;
            assert_eq!(old_after.state, IssueState::Closed);
            assert!(!old_after.is_pinned);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn comment_edit_sync_protection_local_merge_id_migration_and_rollback() {
        let db = Database::open_in_memory().unwrap();
        db.with_conn(|conn| {
            let repo = seed_repo(conn);
            let issue = make_remote_issue(RemoteIssue {
                id: "I_edit_1",
                repo_id: &repo.id,
                repo_full_name: &repo.full_name,
                number: 10,
                title: "Comment editing",
                body: "",
                state: IssueState::Open,
                column_id: Some("col-todo"),
                author: Some("alice"),
                assignees: &[],
                labels: &[],
            });
            upsert_issue(conn, &issue)?;

            let remote_c1 = IssueComment {
                id: "IC_rem_1".to_string(),
                author_login: "alice".to_string(),
                author_avatar_url: None,
                body: "Original body".to_string(),
                created_at: "2026-01-01T00:00:00Z".to_string(),
                updated_at: "2026-01-01T00:00:00Z".to_string(),
            };
            let remote_c2 = IssueComment {
                id: "IC_rem_2".to_string(),
                author_login: "bob".to_string(),
                author_avatar_url: None,
                body: "Second comment".to_string(),
                created_at: "2026-01-01T01:00:00Z".to_string(),
                updated_at: "2026-01-01T01:00:00Z".to_string(),
            };
            sync_full_remote_comments(conn, &issue.id, &[remote_c1.clone(), remote_c2.clone()])?;
            assert_eq!(list_issue_comments(conn, &issue.id)?.len(), 2);

            // Editing a remote comment enqueues UPDATE_COMMENT and protects it from stale sync.
            let (edited, payload) =
                update_issue_comment_local(conn, &issue.id, "IC_rem_1", "  Edited body  ")?;
            assert_eq!(edited.body, "Edited body");
            let payload = payload.expect("remote comment edit should enqueue outbox job");
            let job_id = outbox::enqueue(conn, outbox::ACTION_UPDATE_COMMENT, &payload)?;

            // Stale full sync with IC_rem_2 deleted must keep IC_rem_1's local edit AND delete IC_rem_2.
            sync_full_remote_comments(conn, &issue.id, std::slice::from_ref(&remote_c1))?;
            let after_sync = list_issue_comments(conn, &issue.id)?;
            assert_eq!(after_sync.len(), 1);
            assert_eq!(after_sync[0].id, "IC_rem_1");
            assert_eq!(after_sync[0].body, "Edited body");
            assert_eq!(get_issue_by_id(conn, &issue.id)?.comments_count, 1);

            // Rollback restores original body and timestamp.
            let outcome = outbox::record_failure(conn, job_id, "403 forbidden", true)?;
            match outcome {
                outbox::FailureOutcome::Exhausted { job } => {
                    assert!(outbox::rollback_job(conn, &job)?);
                }
                other => panic!("expected Exhausted, got {other:?}"),
            }
            let restored = list_issue_comments(conn, &issue.id)?;
            assert_eq!(restored[0].body, "Original body");
            assert_eq!(restored[0].updated_at, "2026-01-01T00:00:00Z");

            // Editing a PENDING local-comment merges into ADD_COMMENT payload without extra job.
            let local_c = IssueComment {
                id: "local-comment-merge".to_string(),
                author_login: "alice".to_string(),
                author_avatar_url: None,
                body: "First draft".to_string(),
                created_at: "2026-01-02T00:00:00Z".to_string(),
                updated_at: "2026-01-02T00:00:00Z".to_string(),
            };
            insert_issue_comment(conn, &issue.id, &local_c)?;
            let add_job_id = outbox::enqueue(
                conn,
                outbox::ACTION_ADD_COMMENT,
                &crate::models::AddCommentPayload {
                    local_comment_id: Some(local_c.id.clone()),
                    issue_id: issue.id.clone(),
                    repo_full_name: repo.full_name.clone(),
                    issue_number: issue.number,
                    body: "First draft".to_string(),
                },
            )?;
            let (merged, maybe_payload) =
                update_issue_comment_local(conn, &issue.id, &local_c.id, "Merged draft")?;
            assert!(maybe_payload.is_none());
            assert_eq!(merged.body, "Merged draft");
            assert_eq!(outbox::pending_count(conn)?, 1);

            // Simulate ADD_COMMENT IN_FLIGHT; subsequent edit enqueues UPDATE_COMMENT which waits and migrates.
            let claimed_add = outbox::claim_next_pending(conn)?.unwrap();
            assert_eq!(claimed_add.id, add_job_id);
            let (_, inflight_payload) =
                update_issue_comment_local(conn, &issue.id, &local_c.id, "Second edit")?;
            let edit_job_id = outbox::enqueue(
                conn,
                outbox::ACTION_UPDATE_COMMENT,
                &inflight_payload.expect("in-flight ADD_COMMENT edit must enqueue UPDATE_COMMENT"),
            )?;
            // UPDATE_COMMENT must NOT be claimed while parent ADD_COMMENT is IN_FLIGHT.
            assert!(outbox::claim_next_pending(conn)?.is_none());

            let confirmed = IssueComment {
                id: "IC_remote_new".to_string(),
                author_login: "alice".to_string(),
                author_avatar_url: Some("https://avatars.githubusercontent.com/u/1".to_string()),
                body: "Merged draft".to_string(),
                created_at: "2026-01-02T00:00:01Z".to_string(),
                updated_at: "2026-01-02T00:00:01Z".to_string(),
            };
            confirm_issue_comment(conn, &issue.id, &local_c.id, &confirmed)?;
            outbox::mark_completed(conn, add_job_id)?;

            // Confirmed row preserves local edit body and avatar.
            let after_confirm = list_issue_comments(conn, &issue.id)?
                .into_iter()
                .find(|c| c.id == "IC_remote_new")
                .unwrap();
            assert_eq!(after_confirm.body, "Second edit");
            assert_eq!(
                after_confirm.author_avatar_url.as_deref(),
                Some("https://avatars.githubusercontent.com/u/1")
            );

            // Queued UPDATE_COMMENT migrated to IC_remote_new and is now claimable.
            let claimed_edit = outbox::claim_next_pending(conn)?.unwrap();
            assert_eq!(claimed_edit.id, edit_job_id);
            let migrated: UpdateCommentPayload = serde_json::from_str(&claimed_edit.payload_json)?;
            assert_eq!(migrated.comment_id, "IC_remote_new");
            assert_eq!(migrated.previous_body, "Merged draft");
            assert_eq!(migrated.body, "Second edit");

            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn include_participated_and_mentions_include_commented_threads() {
        let db = Database::open_in_memory().unwrap();
        db.with_conn(|conn| {
            let repo = seed_repo(conn);
            let assigned = make_remote_issue(RemoteIssue {
                id: "I_assigned",
                repo_id: &repo.id,
                repo_full_name: &repo.full_name,
                number: 1,
                title: "My task",
                body: "",
                state: IssueState::Open,
                column_id: Some("col-todo"),
                author: Some("alice"),
                assignees: &["alice"],
                labels: &[],
            });
            let remote_thread = make_remote_issue(RemoteIssue {
                id: "I_remote_thread",
                repo_id: &repo.id,
                repo_full_name: &repo.full_name,
                number: 2,
                title: "Discussion without tag",
                body: "No mention here",
                state: IssueState::Open,
                column_id: Some("col-todo"),
                author: Some("bob"),
                assignees: &["bob"],
                labels: &[],
            });
            let local_thread = make_remote_issue(RemoteIssue {
                id: "I_local_thread",
                repo_id: &repo.id,
                repo_full_name: &repo.full_name,
                number: 3,
                title: "Local comment thread",
                body: "Also no mention",
                state: IssueState::Open,
                column_id: Some("col-todo"),
                author: Some("carol"),
                assignees: &["carol"],
                labels: &[],
            });
            let unrelated = make_remote_issue(RemoteIssue {
                id: "I_unrelated",
                repo_id: &repo.id,
                repo_full_name: &repo.full_name,
                number: 4,
                title: "Someone else",
                body: "",
                state: IssueState::Open,
                column_id: Some("col-todo"),
                author: Some("bob"),
                assignees: &["bob"],
                labels: &[],
            });
            upsert_issues_batch(conn, &[assigned, remote_thread, local_thread, unrelated])?;
            save_commented_issue_ids(conn, &["I_remote_thread".to_string()])?;
            insert_issue_comment(
                conn,
                "I_local_thread",
                &IssueComment {
                    id: "local-c-1".to_string(),
                    author_login: "Alice".to_string(),
                    author_avatar_url: None,
                    body: "I commented here".to_string(),
                    created_at: "2026-01-01T00:00:00Z".to_string(),
                    updated_at: "2026-01-01T00:00:00Z".to_string(),
                },
            )?;

            let snap_mine_only = get_board_snapshot(
                conn,
                &BoardFilter {
                    assignee: Some("alice".to_string()),
                    include_participated: false,
                    ..BoardFilter::default()
                },
                SyncStatusEvent::default(),
                Some("alice".to_string()),
            )?;
            assert_eq!(snap_mine_only.issues.len(), 1);
            assert_eq!(snap_mine_only.issues[0].id, "I_assigned");

            let snap_with_threads = get_board_snapshot(
                conn,
                &BoardFilter {
                    assignee: Some("alice".to_string()),
                    include_participated: true,
                    ..BoardFilter::default()
                },
                SyncStatusEvent::default(),
                Some("alice".to_string()),
            )?;
            let ids: HashSet<&str> = snap_with_threads
                .issues
                .iter()
                .map(|i| i.id.as_str())
                .collect();
            assert_eq!(
                ids,
                HashSet::from(["I_assigned", "I_remote_thread", "I_local_thread"])
            );
            assert_eq!(snap_with_threads.view_counts.mentions, 2);
            assert!(snap_with_threads
                .participated_issue_ids
                .contains(&"I_remote_thread".to_string()));
            assert!(snap_with_threads
                .participated_issue_ids
                .contains(&"I_local_thread".to_string()));

            let snap_mentions = get_board_snapshot(
                conn,
                &BoardFilter {
                    quick_view: QuickView::Mentions,
                    ..BoardFilter::default()
                },
                SyncStatusEvent::default(),
                Some("alice".to_string()),
            )?;
            let mention_ids: HashSet<&str> = snap_mentions
                .issues
                .iter()
                .map(|i| i.id.as_str())
                .collect();
            assert_eq!(
                mention_ids,
                HashSet::from(["I_remote_thread", "I_local_thread"])
            );

            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn upsert_clears_enriched_at_when_comments_count_changes() {
        let db = Database::open_in_memory().unwrap();
        db.with_conn(|conn| {
            let repo = seed_repo(conn);
            let mut issue = make_remote_issue(RemoteIssue {
                id: "I_cmt_cnt",
                repo_id: &repo.id,
                repo_full_name: &repo.full_name,
                number: 99,
                title: "Same timestamp new comment",
                body: "",
                state: IssueState::Open,
                column_id: Some("col-todo"),
                author: Some("alice"),
                assignees: &[],
                labels: &[],
            });
            issue.comments_count = 1;
            upsert_issue(conn, &issue)?;
            conn.execute(
                "UPDATE issues SET enriched_at = datetime('now') WHERE id = ?1",
                [&issue.id],
            )?;
            assert!(issues_due_for_enrichment(conn, 10)?.is_empty());

            // Same updated_at, changed comments_count must clear enriched_at.
            issue.comments_count = 2;
            upsert_issue(conn, &issue)?;
            assert_eq!(issues_due_for_enrichment(conn, 10)?, vec!["I_cmt_cnt"]);
            Ok(())
        })
        .unwrap();
    }
}
