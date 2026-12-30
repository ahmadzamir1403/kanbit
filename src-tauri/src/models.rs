use serde::{Deserialize, Serialize};

/// Synchronization strategy between local Kanban columns and GitHub.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[derive(Default)]
pub enum SyncMode {
    #[serde(alias = "projectsV2")]
    ProjectsV2,
    #[default]
    Labels,
    Hybrid,
}

/// Issue open/closed state matching GitHub and SQLite storage ("OPEN" | "CLOSED").
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
#[derive(Default)]
pub enum IssueState {
    #[default]
    Open,
    Closed,
}

impl IssueState {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Open => "OPEN",
            Self::Closed => "CLOSED",
        }
    }

    pub fn from_db(value: &str) -> Self {
        if value.eq_ignore_ascii_case("CLOSED") {
            Self::Closed
        } else {
            Self::Open
        }
    }
}

/// Sidebar quick filter views.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[derive(Default)]
pub enum QuickView {
    #[default]
    Board,
    #[serde(alias = "myIssues")]
    MyIssues,
    Assigned,
    Mentions,
}

/// Authentication source stored in the OS credential manager.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[derive(Default)]
pub enum AuthMethod {
    #[serde(alias = "ghCli")]
    GhCli,
    Pat,
    #[serde(alias = "deviceFlow")]
    DeviceFlow,
    #[default]
    None,
}

/// Current authentication status returned to the frontend (never includes raw tokens).
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AuthState {
    pub authenticated: bool,
    pub method: AuthMethod,
    pub username: Option<String>,
    pub avatar_url: Option<String>,
    pub scopes: Vec<String>,
}

/// Payload returned to initiate GitHub OAuth Device Flow in the UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceCodePrompt {
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: u64,
    pub interval: u64,
}

/// Connected GitHub repository tracked by the local workspace.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    pub id: String,
    pub owner: String,
    pub name: String,
    pub full_name: String,
    pub is_hidden: bool,
    pub open_issue_count: u32,
    pub last_synced_at: Option<String>,
}

/// GitHub Project v2 summary metadata.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectV2Summary {
    pub id: String,
    pub owner: String,
    pub number: i64,
    pub title: String,
    pub status_field_id: String,
    pub is_active: bool,
}

/// Single Kanban board column mapped to a ProjectV2 Status option and/or `status:*` label.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardColumn {
    pub id: String,
    pub board_id: String,
    pub name: String,
    pub position: i32,
    pub project_option_id: Option<String>,
    pub mapped_label: Option<String>,
}

/// GitHub issue label metadata.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IssueLabel {
    pub name: String,
    pub color: String,
    #[serde(default)]
    pub description: Option<String>,
}

/// Minimal GitHub user reference for assignees and authors.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UserRef {
    pub login: String,
    #[serde(default)]
    pub avatar_url: Option<String>,
}

/// Pull request linked to a GitHub issue.
#[derive(Default, Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LinkedPr {
    pub repo_full_name: Option<String>,
    pub head_sha: Option<String>,
    pub mergeable: Option<String>,
    pub merge_state_status: Option<String>,
    pub review_decision: Option<String>,
    pub checks_state: Option<String>,
    pub number: i64,
    pub title: String,
    pub state: String,
    pub html_url: String,
}

/// Compact sub-issue reference nested under a parent issue.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SubIssueRef {
    pub id: String,
    pub number: i64,
    pub title: String,
    pub state: IssueState,
    #[serde(default)]
    pub html_url: Option<String>,
}

/// Explicit GitHub issue blocking relationship reference.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IssueDependencyRef {
    pub id: String,
    pub repo_full_name: String,
    pub number: i64,
    pub title: String,
    pub state: IssueState,
    pub html_url: String,
}

/// Explicit GitHub `blocking` / `blocked_by` relationships for an issue.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct IssueDependencies {
    #[serde(default)]
    pub blocks: Vec<IssueDependencyRef>,
    #[serde(default)]
    pub blocked_by: Vec<IssueDependencyRef>,
}

/// Cached GitHub Issue presented on the Kanban board.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub id: String,
    pub repo_id: String,
    pub repo_full_name: String,
    pub number: i64,
    pub title: String,
    pub body: String,
    pub state: IssueState,
    pub column_id: Option<String>,
    pub project_item_id: Option<String>,
    pub parent_issue_id: Option<String>,
    pub author_login: Option<String>,
    pub author_avatar_url: Option<String>,
    pub assignees: Vec<UserRef>,
    pub labels: Vec<IssueLabel>,
    pub linked_prs: Vec<LinkedPr>,
    pub sub_issues: Vec<SubIssueRef>,
    #[serde(default)]
    pub dependencies: IssueDependencies,
    pub html_url: String,
    pub created_at: String,
    pub updated_at: String,
    pub is_pinned: bool,
    #[serde(default)]
    pub is_hidden: bool,
    #[serde(default)]
    pub comments_count: u32,
    #[serde(default)]
    pub new_comments_count: u32,
    #[serde(default)]
    pub has_new_comments: bool,
}

/// Comment attached to an issue.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueComment {
    pub id: String,
    pub author_login: String,
    #[serde(default)]
    pub author_avatar_url: Option<String>,
    pub body: String,
    pub created_at: String,
    pub updated_at: String,
}

/// Full issue detail loaded lazily when an issue is opened in the inspector.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueDetail {
    pub issue: Issue,
    pub comments: Vec<IssueComment>,
}

/// Filter parameters for `get_board_snapshot`.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BoardFilter {
    #[serde(default)]
    pub search: String,
    #[serde(default)]
    pub quick_view: QuickView,
    #[serde(default)]
    pub repo_ids: Vec<String>,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub assignee: Option<String>,
    #[serde(default)]
    pub include_participated: bool,
    #[serde(default)]
    pub unassigned: bool,
    #[serde(default)]
    pub show_hidden_repos: bool,
    #[serde(default)]
    pub include_closed: bool,
}

/// Counts for each sidebar quick view computed with all active filters except `quick_view`.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ViewCounts {
    pub board: usize,
    pub my_issues: usize,
    pub assigned: usize,
    pub mentions: usize,
}

/// Current state of the background sync worker.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[derive(Default)]
pub enum SyncState {
    #[default]
    Idle,
    Syncing,
    Error,
}

/// Event payload emitted on `sync:status`.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatusEvent {
    pub state: SyncState,
    pub message: Option<String>,
    pub last_synced_at: Option<String>,
    pub rate_limit_remaining: Option<u32>,
    pub rate_limit_total: Option<u32>,
}

/// Per-repository sync progress/failure event emitted on `sync:repo`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoSyncProgressEvent {
    pub repo_id: Option<String>,
    pub repo_full_name: Option<String>,
    pub state: String,
    pub error: Option<String>,
    pub completed: usize,
    pub total: usize,
    pub issues_count: Option<usize>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TrackingMode {
    #[default]
    Automatic,
    Explicit,
}

/// User-configured sync settings persisted in `app_settings`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncConfig {
    pub mode: SyncMode,
    pub active_project_id: Option<String>,
    pub poll_interval_secs: u64,
    #[serde(default)]
    pub tracking_mode: TrackingMode,
    pub tracked_repo_ids: Vec<String>,
}

impl SyncConfig {
    pub fn tracking_paused(&self) -> bool {
        self.tracking_mode == TrackingMode::Explicit && self.tracked_repo_ids.is_empty()
    }
}

impl Default for SyncConfig {
    fn default() -> Self {
        Self {
            mode: SyncMode::Labels,
            active_project_id: None,
            poll_interval_secs: 45,
            tracking_mode: TrackingMode::Automatic,
            tracked_repo_ids: Vec::new(),
        }
    }
}

/// Result summary returned from `trigger_manual_sync`.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncReport {
    pub repos_synced: usize,
    pub issues_updated: usize,
    pub outbox_processed: usize,
    pub rate_limit_remaining: Option<u32>,
    pub synced_at: String,
}

/// Complete local snapshot of the board returned by `get_board_snapshot`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardSnapshot {
    pub recent_comments: std::collections::HashMap<String, Vec<IssueComment>>,
    pub repositories: Vec<Repository>,
    pub projects: Vec<ProjectV2Summary>,
    pub columns: Vec<BoardColumn>,
    pub issues: Vec<Issue>,
    pub pinned_issue_ids: Vec<String>,
    #[serde(default)]
    pub participated_issue_ids: Vec<String>,
    #[serde(default)]
    pub hidden_issue_count: u32,
    pub sync_config: SyncConfig,
    pub sync_status: SyncStatusEvent,
    pub current_user: Option<String>,
    pub view_counts: ViewCounts,
}

/// Platform and installation metadata used to drive update behavior safely.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AppInstallInfo {
    pub version: String,
    pub install_kind: String,
    pub supports_self_update: bool,
    pub exe_path: String,
    #[serde(default)]
    pub installed_exe_path: Option<String>,
}

/// Input payload for `create_issue`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateIssueInput {
    pub repo_id: String,
    pub title: String,
    #[serde(default)]
    pub body: String,
    pub column_id: Option<String>,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub assignees: Vec<String>,
}

/// Patch payload for `update_issue`.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct IssuePatch {
    pub title: Option<String>,
    pub body: Option<String>,
    pub state: Option<IssueState>,
    pub column_id: Option<String>,
    pub labels: Option<Vec<String>>,
    pub assignees: Option<Vec<String>>,
}

/// Event payload emitted on `outbox:failed` when a GitHub mutation fails or rolls back.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboxFailedEvent {
    pub outbox_id: i64,
    pub action_type: String,
    #[serde(default)]
    pub issue_id: Option<String>,
    pub error: String,
    pub rolled_back: bool,
}

/// Event payload emitted on `outbox:completed` when a queued local mutation finishes syncing to GitHub.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboxCompletedEvent {
    pub outbox_id: i64,
    pub action_type: String,
    pub issue_id: Option<String>,
    pub issue_number: Option<i64>,
    pub repo_full_name: Option<String>,
    pub summary: String,
}

// ---------------------------------------------------------------------------
// Internal outbox mutation payload types (persisted in sync_outbox.payload_json)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveStatusPayload {
    pub issue_id: String,
    pub previous_column_id: Option<String>,
    #[serde(default)]
    pub previous_labels: Option<Vec<IssueLabel>>,
    pub target_column_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateIssuePayload {
    pub local_issue_id: String,
    pub repo_id: String,
    pub repo_full_name: String,
    pub title: String,
    pub body: String,
    pub column_id: Option<String>,
    pub labels: Vec<String>,
    pub assignees: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateIssuePayload {
    pub issue_id: String,
    pub repo_full_name: String,
    pub issue_number: i64,
    pub previous_title: String,
    pub previous_body: String,
    pub previous_state: IssueState,
    pub previous_column_id: Option<String>,
    pub previous_labels: Vec<IssueLabel>,
    pub previous_assignees: Vec<UserRef>,
    pub patch: IssuePatch,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddCommentPayload {
    pub local_comment_id: Option<String>,
    pub issue_id: String,
    pub repo_full_name: String,
    pub issue_number: i64,
    pub body: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCommentPayload {
    pub issue_id: String,
    pub repo_full_name: String,
    pub issue_number: i64,
    pub comment_id: String,
    pub previous_body: String,
    pub previous_updated_at: String,
    pub body: String,
}
