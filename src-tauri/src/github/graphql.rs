use reqwest::header::{ACCEPT, AUTHORIZATION};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{AppError, AppResult};
use crate::github::{GitHubClient, GITHUB_GRAPHQL_URL};
use crate::models::{
    BoardColumn, Issue, IssueComment, IssueDependencies, IssueDependencyRef, IssueLabel,
    IssueState, LinkedPr, ProjectV2Summary, Repository, SubIssueRef, UserRef,
};
use crate::sync::labels::column_name_to_status_label;

#[derive(Debug, Serialize)]
struct GraphQLRequest<'a> {
    query: &'a str,
    variables: Value,
}

#[derive(Debug, Deserialize)]
struct GraphQLResponse<T> {
    data: Option<T>,
    #[serde(default)]
    errors: Vec<GraphQLErrorItem>,
}

#[derive(Debug, Deserialize)]
struct GraphQLErrorItem {
    message: String,
}

/// Paginated batch of GitHub Project v2 items with updatedAt delta cursor tracking.
#[derive(Debug, Clone)]
pub struct ProjectItemsPage {
    pub repositories: Vec<Repository>,
    pub issues: Vec<Issue>,
    pub end_cursor: Option<String>,
    pub has_next_page: bool,
    pub max_updated_at: Option<String>,
}

impl GitHubClient {
    async fn execute_graphql<T: serde::de::DeserializeOwned>(
        &self,
        token: &str,
        query: &str,
        variables: Value,
    ) -> AppResult<T> {
        let resp = self
            .http()
            .post(GITHUB_GRAPHQL_URL)
            .header(AUTHORIZATION, Self::auth_header(token)?)
            .header(ACCEPT, "application/json")
            .json(&GraphQLRequest { query, variables })
            .send()
            .await?;

        let parsed: GraphQLResponse<T> = self.parse_json_response(resp).await?;

        if !parsed.errors.is_empty()
            && !(query.contains("query IssueEnrichmentBatch(") && parsed.data.is_some())
        {
            let joined = parsed
                .errors
                .into_iter()
                .map(|e| e.message)
                .collect::<Vec<_>>()
                .join("; ");
            return Err(AppError::GraphQL(joined));
        }

        parsed
            .data
            .ok_or_else(|| AppError::GraphQL("GraphQL response contained no data".to_string()))
    }

    /// Updates an existing GitHub issue comment by GraphQL node ID.
    pub async fn update_comment_graphql(
        &self,
        token: &str,
        comment_node_id: &str,
        body: &str,
    ) -> AppResult<IssueComment> {
        const MUTATION: &str = r#"
            mutation UpdateIssueComment($id: ID!, $body: String!) {
              updateIssueComment(input: { id: $id, body: $body }) {
                issueComment {
                  id
                  body
                  createdAt
                  updatedAt
                  author {
                    login
                    avatarUrl
                  }
                }
              }
            }
        "#;

        let data: Value = self
            .execute_graphql(
                token,
                MUTATION,
                json!({
                    "id": comment_node_id,
                    "body": body,
                }),
            )
            .await?;

        let node = &data["updateIssueComment"]["issueComment"];
        let id = node["id"]
            .as_str()
            .ok_or_else(|| AppError::GraphQL("updateIssueComment returned no comment ID".into()))?;
        Ok(IssueComment {
            id: id.to_string(),
            author_login: node["author"]["login"]
                .as_str()
                .unwrap_or("ghost")
                .to_string(),
            author_avatar_url: node["author"]["avatarUrl"].as_str().map(ToOwned::to_owned),
            body: node["body"].as_str().unwrap_or_default().to_string(),
            created_at: node["createdAt"].as_str().unwrap_or_default().to_string(),
            updated_at: node["updatedAt"].as_str().unwrap_or_default().to_string(),
        })
    }

    /// Updates an issue comment, routing numeric IDs to REST and GraphQL node IDs to GraphQL.
    pub async fn update_comment(
        &self,
        token: &str,
        full_name: &str,
        comment_id: &str,
        body: &str,
    ) -> AppResult<IssueComment> {
        let trimmed = comment_id.trim();
        if !trimmed.is_empty() && trimmed.bytes().all(|b| b.is_ascii_digit()) {
            self.patch_comment_rest(token, full_name, trimmed, body)
                .await
        } else {
            self.update_comment_graphql(token, trimmed, body).await
        }
    }

    pub async fn transfer_issue(
        &self,
        token: &str,
        issue_id: &str,
        repository_id: &str,
    ) -> AppResult<Value> {
        self.execute_graphql(
            token,
            r#"
            mutation TransferIssue($issue: ID!, $repo: ID!) {
                transferIssue(input: {issueId: $issue, repositoryId: $repo}) {
                    issue {
                        id number url updatedAt
                        labels(first: 100) { nodes { name color description } }
                        assignees(first: 100) { nodes { login avatarUrl } }
                    }
                }
            }
        "#,
            json!({"issue": issue_id, "repo": repository_id}),
        )
        .await
    }

    /// Lists GitHub Projects v2 accessible to the authenticated viewer (user + org projects).
    pub async fn fetch_viewer_projects(&self, token: &str) -> AppResult<Vec<ProjectV2Summary>> {
        const QUERY: &str = r#"
            query ViewerProjects {
              viewer {
                login
                projectsV2(first: 20) {
                  nodes {
                    id
                    number
                    title
                    field(name: "Status") {
                      ... on ProjectV2SingleSelectField {
                        id
                      }
                    }
                  }
                }
                organizations(first: 15) {
                  nodes {
                    login
                    projectsV2(first: 20) {
                      nodes {
                        id
                        number
                        title
                        field(name: "Status") {
                          ... on ProjectV2SingleSelectField {
                            id
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
        "#;

        let data: Value = self.execute_graphql(token, QUERY, json!({})).await?;
        let mut projects = Vec::new();

        let viewer_login = data["viewer"]["login"]
            .as_str()
            .unwrap_or("viewer")
            .to_string();

        if let Some(nodes) = data["viewer"]["projectsV2"]["nodes"].as_array() {
            for node in nodes {
                if let Some(summary) = parse_project_summary(node, &viewer_login) {
                    projects.push(summary);
                }
            }
        }

        if let Some(orgs) = data["viewer"]["organizations"]["nodes"].as_array() {
            for org in orgs {
                let org_login = org["login"].as_str().unwrap_or("org").to_string();
                if let Some(nodes) = org["projectsV2"]["nodes"].as_array() {
                    for node in nodes {
                        if let Some(summary) = parse_project_summary(node, &org_login) {
                            projects.push(summary);
                        }
                    }
                }
            }
        }

        Ok(projects)
    }

    /// Fetches the `Status` single-select field ID and its ordered column options for a Project v2.
    pub async fn fetch_project_columns(
        &self,
        token: &str,
        project_id: &str,
    ) -> AppResult<(String, Vec<BoardColumn>)> {
        const QUERY: &str = r#"
            query ProjectStatusField($projectId: ID!) {
              node(id: $projectId) {
                ... on ProjectV2 {
                  id
                  field(name: "Status") {
                    ... on ProjectV2SingleSelectField {
                      id
                      name
                      options {
                        id
                        name
                      }
                    }
                  }
                }
              }
            }
        "#;

        let data: Value = self
            .execute_graphql(token, QUERY, json!({ "projectId": project_id }))
            .await?;

        let field = &data["node"]["field"];
        let status_field_id = field["id"]
            .as_str()
            .ok_or_else(|| {
                AppError::GraphQL(format!(
                    "Project {project_id} does not expose a single-select Status field"
                ))
            })?
            .to_string();

        let options = field["options"].as_array().cloned().unwrap_or_default();
        let mut columns = Vec::with_capacity(options.len());
        for (idx, opt) in options.iter().enumerate() {
            let opt_id = match opt["id"].as_str() {
                Some(id) => id.to_string(),
                None => continue,
            };
            let name = opt["name"].as_str().unwrap_or("Untitled").to_string();
            let mapped_label = Some(column_name_to_status_label(&name));
            columns.push(BoardColumn {
                id: format!("pv2-{project_id}-{opt_id}"),
                board_id: project_id.to_string(),
                name,
                position: idx as i32,
                project_option_id: Some(opt_id),
                mapped_label,
            });
        }

        Ok((status_field_id, columns))
    }

    /// Fetches paginated Project v2 items with `updatedAt` delta cursor filtering.
    pub async fn fetch_project_items(
        &self,
        token: &str,
        project_id: &str,
        after_cursor: Option<&str>,
        updated_since: Option<&str>,
    ) -> AppResult<ProjectItemsPage> {
        const QUERY: &str = r#"
            query ProjectItems($projectId: ID!, $after: String) {
              node(id: $projectId) {
                ... on ProjectV2 {
                  items(first: 100, after: $after) {
                    pageInfo {
                      hasNextPage
                      endCursor
                    }
                    nodes {
                      id
                      updatedAt
                      fieldValueByName(name: "Status") {
                        ... on ProjectV2ItemFieldSingleSelectValue {
                          optionId
                          name
                        }
                      }
                      content {
                        ... on Issue {
                          id
                          number
                          title
                          body
                          state
                          url
                          createdAt
                          updatedAt
                          comments {
                            totalCount
                          }
                          author {
                            login avatarUrl
                          }
                          repository {
                            id
                            name
                            nameWithOwner
                            owner {
                              login
                            }
                          }
                          assignees(first: 10) {
                            nodes {
                              login
                              avatarUrl
                            }
                          }
                          labels(first: 20) {
                            nodes {
                              name
                              color
                              description
                            }
                          }
                          closedByPullRequestsReferences(includeClosedPrs: true, first: 10) {
                            nodes {
                              number title state url isDraft headRefOid
                              repository { nameWithOwner }
                              mergeable mergeStateStatus reviewDecision
                            }
                          }
                          blockedBy(first: 25) {
                            nodes {
                              id
                              number
                              title
                              state
                              url
                              repository {
                                nameWithOwner
                              }
                            }
                          }
                          blocking(first: 25) {
                            nodes {
                              id
                              number
                              title
                              state
                              url
                              repository {
                                nameWithOwner
                              }
                            }
                          }
                        }
                      }
                    }
                  }
                }
              }
            }
        "#;

        let data: Value = self
            .execute_graphql(
                token,
                QUERY,
                json!({
                    "projectId": project_id,
                    "after": after_cursor,
                }),
            )
            .await?;

        let items_obj = &data["node"]["items"];
        if !items_obj["nodes"].is_array() || !items_obj["pageInfo"]["hasNextPage"].is_boolean() {
            return Err(AppError::GraphQL("Incomplete project page".into()));
        }
        let has_next_page = items_obj["pageInfo"]["hasNextPage"]
            .as_bool()
            .unwrap_or(false);
        let end_cursor = items_obj["pageInfo"]["endCursor"]
            .as_str()
            .map(ToOwned::to_owned);

        let mut repositories = Vec::new();
        let mut issues = Vec::new();
        let mut max_updated_at: Option<String> = updated_since.map(ToOwned::to_owned);

        if let Some(nodes) = items_obj["nodes"].as_array() {
            for item in nodes {
                let item_id = match item["id"].as_str() {
                    Some(id) => id.to_string(),
                    None => continue,
                };
                let item_updated_at = item["updatedAt"].as_str().unwrap_or_default();

                // Skip unchanged items when performing an incremental updatedAt delta sync.
                if let Some(since) = updated_since {
                    let content_updated = item["content"]["updatedAt"].as_str().unwrap_or_default();
                    if !item_updated_at.is_empty()
                        && item_updated_at < since
                        && content_updated < since
                    {
                        continue;
                    }
                }

                let content = &item["content"];
                let Some(issue_id) = content["id"].as_str() else {
                    // Draft issue or pull request — skip non-Issue nodes.
                    continue;
                };

                let repo_node = &content["repository"];
                let Some(repo_id) = repo_node["id"].as_str() else {
                    continue;
                };
                let repo_name = repo_node["name"].as_str().unwrap_or_default().to_string();
                let repo_owner = repo_node["owner"]["login"]
                    .as_str()
                    .unwrap_or_default()
                    .to_string();
                let repo_full_name = repo_node["nameWithOwner"]
                    .as_str()
                    .map(ToOwned::to_owned)
                    .unwrap_or_else(|| format!("{repo_owner}/{repo_name}"));

                repositories.push(Repository {
                    id: repo_id.to_string(),
                    owner: repo_owner,
                    name: repo_name,
                    full_name: repo_full_name.clone(),
                    is_hidden: false,
                    open_issue_count: 0,
                    last_synced_at: None,
                });

                let option_id = item["fieldValueByName"]["optionId"].as_str();
                let column_id = option_id.map(|oid| format!("pv2-{project_id}-{oid}"));

                let assignees = content["assignees"]["nodes"]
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

                let labels = content["labels"]["nodes"]
                    .as_array()
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|l| {
                                Some(IssueLabel {
                                    name: l["name"].as_str()?.to_string(),
                                    color: l["color"].as_str().unwrap_or("30363d").to_string(),
                                    description: l["description"].as_str().map(ToOwned::to_owned),
                                })
                            })
                            .collect()
                    })
                    .unwrap_or_default();

                let linked_prs = content["closedByPullRequestsReferences"]["nodes"]
                    .as_array()
                    .map(|arr| arr.iter().filter_map(parse_linked_pr).collect())
                    .unwrap_or_default();

                let updated_at = content["updatedAt"]
                    .as_str()
                    .unwrap_or(item_updated_at)
                    .to_string();

                let effective_ts = if item_updated_at > updated_at.as_str() {
                    item_updated_at
                } else {
                    updated_at.as_str()
                };
                if !effective_ts.is_empty()
                    && max_updated_at
                        .as_deref()
                        .map(|m| effective_ts > m)
                        .unwrap_or(true)
                {
                    max_updated_at = Some(effective_ts.to_string());
                }

                let dependencies = IssueDependencies {
                    blocks: parse_dependency_nodes(&content["blocking"]["nodes"]),
                    blocked_by: parse_dependency_nodes(&content["blockedBy"]["nodes"]),
                };

                issues.push(Issue {
                    id: issue_id.to_string(),
                    repo_id: repo_id.to_string(),
                    repo_full_name,
                    number: content["number"].as_i64().unwrap_or_default(),
                    title: content["title"].as_str().unwrap_or_default().to_string(),
                    body: content["body"].as_str().unwrap_or_default().to_string(),
                    state: IssueState::from_db(content["state"].as_str().unwrap_or("OPEN")),
                    column_id,
                    project_item_id: Some(item_id),
                    parent_issue_id: None,
                    author_avatar_url: content["author"]["avatarUrl"].as_str().map(str::to_owned),
                    author_login: content["author"]["login"].as_str().map(ToOwned::to_owned),
                    assignees,
                    labels,
                    linked_prs,
                    sub_issues: Vec::new(),
                    dependencies,
                    html_url: content["url"].as_str().unwrap_or_default().to_string(),
                    created_at: content["createdAt"]
                        .as_str()
                        .unwrap_or_default()
                        .to_string(),
                    updated_at,
                    is_pinned: false,
                    is_hidden: false,
                    comments_count: content["comments"]["totalCount"].as_u64().unwrap_or(0) as u32,
                    new_comments_count: 0,
                    has_new_comments: false,
                });
            }
        }

        Ok(ProjectItemsPage {
            repositories,
            issues,
            end_cursor,
            has_next_page,
            max_updated_at,
        })
    }

    /// Updates a Project v2 item's `Status` single-select field via `updateProjectV2ItemFieldValue`.
    pub async fn update_project_item_status(
        &self,
        token: &str,
        project_id: &str,
        item_id: &str,
        status_field_id: &str,
        option_id: &str,
    ) -> AppResult<()> {
        const MUTATION: &str = r#"
            mutation UpdateProjectItemStatus(
              $projectId: ID!,
              $itemId: ID!,
              $fieldId: ID!,
              $optionId: String!
            ) {
              updateProjectV2ItemFieldValue(
                input: {
                  projectId: $projectId
                  itemId: $itemId
                  fieldId: $fieldId
                  value: { singleSelectOptionId: $optionId }
                }
              ) {
                projectV2Item {
                  id
                }
              }
            }
        "#;

        let _: Value = self
            .execute_graphql(
                token,
                MUTATION,
                json!({
                    "projectId": project_id,
                    "itemId": item_id,
                    "fieldId": status_field_id,
                    "optionId": option_id,
                }),
            )
            .await?;

        Ok(())
    }

    /// Adds an existing GitHub Issue (`content_id` node ID) to a Project v2, returning the `ProjectV2Item` ID.
    pub async fn add_issue_to_project(
        &self,
        token: &str,
        project_id: &str,
        content_id: &str,
    ) -> AppResult<String> {
        const MUTATION: &str = r#"
            mutation AddIssueToProject($projectId: ID!, $contentId: ID!) {
              addProjectV2ItemById(input: { projectId: $projectId, contentId: $contentId }) {
                item {
                  id
                }
              }
            }
        "#;

        let data: Value = self
            .execute_graphql(
                token,
                MUTATION,
                json!({
                    "projectId": project_id,
                    "contentId": content_id,
                }),
            )
            .await?;

        data["addProjectV2ItemById"]["item"]["id"]
            .as_str()
            .map(ToOwned::to_owned)
            .ok_or_else(|| {
                AppError::GraphQL("addProjectV2ItemById returned no item ID".to_string())
            })
    }

    /// Queries sub-issues and linked Pull Requests for a single issue (lazy inspector enrichment).
    pub async fn fetch_issue_relations(
        &self,
        token: &str,
        owner: &str,
        repo: &str,
        number: i64,
    ) -> AppResult<(Vec<SubIssueRef>, Vec<LinkedPr>)> {
        const QUERY: &str = r#"
            query IssueRelations($owner: String!, $repo: String!, $number: Int!) {
              repository(owner: $owner, name: $repo) {
                issue(number: $number) {
                  trackedIssues(first: 25) {
                    nodes {
                      id
                      number
                      title
                      state
                      url
                    }
                  }
                  closedByPullRequestsReferences(includeClosedPrs: true, first: 15) {
                    nodes {
                      number title state url isDraft headRefOid
                      repository { nameWithOwner }
                      mergeable mergeStateStatus reviewDecision
                      commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
                    }
                  }
                }
              }
            }
        "#;

        let data: Value = self
            .execute_graphql(
                token,
                QUERY,
                json!({
                    "owner": owner,
                    "repo": repo,
                    "number": number,
                }),
            )
            .await?;

        let issue_node = &data["repository"]["issue"];
        let sub_issues = issue_node["trackedIssues"]["nodes"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|n| {
                        Some(SubIssueRef {
                            id: n["id"].as_str()?.to_string(),
                            number: n["number"].as_i64()?,
                            title: n["title"].as_str().unwrap_or_default().to_string(),
                            state: IssueState::from_db(n["state"].as_str().unwrap_or("OPEN")),
                            html_url: n["url"].as_str().map(ToOwned::to_owned),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();

        let linked_prs = issue_node["closedByPullRequestsReferences"]["nodes"]
            .as_array()
            .map(|arr| arr.iter().filter_map(parse_linked_pr).collect())
            .unwrap_or_default();

        Ok((sub_issues, linked_prs))
    }

    /// Batched GraphQL enrichment for open issues: fetches explicit `blockedBy` / `blocking`
    /// relationships, `closedByPullRequestsReferences`, and the latest comments in chunks of 50
    /// so sync never performs N+1 per-issue REST calls.
    pub async fn fetch_issues_enrichment_batch(
        &self,
        token: &str,
        issue_ids: &[String],
    ) -> AppResult<Vec<IssueEnrichment>> {
        const QUERY: &str = r#"
            query IssueEnrichmentBatch($ids: [ID!]!) {
              nodes(ids: $ids) {
                ... on Issue {
                  id
                  blockedBy(first: 25) {
                    nodes {
                      id
                      number
                      title
                      state
                      url
                      repository {
                        nameWithOwner
                      }
                    }
                  }
                  blocking(first: 25) {
                    nodes {
                      id
                      number
                      title
                      state
                      url
                      repository {
                        nameWithOwner
                      }
                    }
                  }
                  closedByPullRequestsReferences(includeClosedPrs: true, first: 10) {
                    nodes {
                      number title state url isDraft headRefOid
                      repository { nameWithOwner }
                      mergeable mergeStateStatus reviewDecision
                    }
                  }
                  comments(last: 3) {
                    totalCount
                    nodes {
                      id
                      body
                      createdAt
                      updatedAt
                      author {
                        login
                        avatarUrl
                      }
                    }
                  }
                }
              }
            }
        "#;

        let mut results = Vec::new();
        for pair in issue_ids.chunks(100) {
            let (left, right) = pair.split_at(pair.len().min(50));
            let (a, b) = tokio::try_join!(
                self.enrich_chunk(token, QUERY, left),
                self.enrich_chunk(token, QUERY, right)
            )?;
            results.extend(a);
            results.extend(b);
        }
        Ok(results)
    }

    async fn enrich_chunk(
        &self,
        token: &str,
        query: &str,
        chunk: &[String],
    ) -> AppResult<Vec<IssueEnrichment>> {
        let mut results = Vec::new();
        if !chunk.is_empty() {
            let data: Value = self
                .execute_graphql(token, query, json!({ "ids": chunk }))
                .await?;

            if let Some(nodes) = data["nodes"].as_array() {
                for node in nodes {
                    let Some(id) = node["id"].as_str() else {
                        continue;
                    };
                    let dependencies = IssueDependencies {
                        blocks: parse_dependency_nodes(&node["blocking"]["nodes"]),
                        blocked_by: parse_dependency_nodes(&node["blockedBy"]["nodes"]),
                    };
                    let linked_prs = node["closedByPullRequestsReferences"]["nodes"]
                        .as_array()
                        .map(|arr| arr.iter().filter_map(parse_linked_pr).collect())
                        .unwrap_or_default();
                    let recent_comments = node["comments"]["nodes"]
                        .as_array()
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|c| {
                                    Some(IssueComment {
                                        id: c["id"].as_str()?.to_string(),
                                        author_login: c["author"]["login"]
                                            .as_str()
                                            .unwrap_or("ghost")
                                            .to_string(),
                                        author_avatar_url: c["author"]["avatarUrl"]
                                            .as_str()
                                            .map(ToOwned::to_owned),
                                        body: c["body"].as_str().unwrap_or_default().to_string(),
                                        created_at: c["createdAt"]
                                            .as_str()
                                            .unwrap_or_default()
                                            .to_string(),
                                        updated_at: c["updatedAt"]
                                            .as_str()
                                            .unwrap_or_default()
                                            .to_string(),
                                    })
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    results.push(IssueEnrichment {
                        issue_id: id.to_string(),
                        dependencies,
                        linked_prs,
                        comments_count: node["comments"]["totalCount"].as_u64().map(|n| n as u32),
                        recent_comments,
                    });
                }
            }
        }
        Ok(results)
    }
}

/// Result of batched GraphQL relation & dependency enrichment for a single issue.
#[derive(Debug, Clone)]
pub struct IssueEnrichment {
    pub issue_id: String,
    pub dependencies: IssueDependencies,
    pub linked_prs: Vec<LinkedPr>,
    pub comments_count: Option<u32>,
    pub recent_comments: Vec<IssueComment>,
}

fn parse_dependency_nodes(val: &Value) -> Vec<IssueDependencyRef> {
    val.as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|n| {
                    let id = n["id"].as_str()?.to_string();
                    let number = n["number"].as_i64()?;
                    let html_url = n["url"].as_str().unwrap_or_default().to_string();
                    let repo_full_name = n["repository"]["nameWithOwner"]
                        .as_str()
                        .map(ToOwned::to_owned)
                        .unwrap_or_else(|| {
                            html_url
                                .strip_prefix("https://github.com/")
                                .and_then(|u| u.split_once("/issues/"))
                                .map(|(r, _)| r.to_string())
                                .unwrap_or_default()
                        });
                    Some(IssueDependencyRef {
                        id,
                        repo_full_name,
                        number,
                        title: n["title"].as_str().unwrap_or_default().to_string(),
                        state: IssueState::from_db(n["state"].as_str().unwrap_or("OPEN")),
                        html_url,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn parse_project_summary(node: &Value, owner: &str) -> Option<ProjectV2Summary> {
    let id = node["id"].as_str()?.to_string();
    let number = node["number"].as_i64()?;
    let title = node["title"].as_str()?.to_string();
    let status_field_id = node["field"]["id"].as_str().unwrap_or_default().to_string();

    Some(ProjectV2Summary {
        id,
        owner: owner.to_string(),
        number,
        title,
        status_field_id,
        is_active: false,
    })
}

fn parse_linked_pr(pr: &Value) -> Option<LinkedPr> {
    let state = pr["state"].as_str()?;
    let draft = state == "OPEN" && pr["isDraft"] == true;
    Some(LinkedPr {
        number: pr["number"].as_i64()?,
        title: pr["title"].as_str()?.to_owned(),
        html_url: pr["url"].as_str()?.to_owned(),
        state: if draft { "DRAFT" } else { state }.to_owned(),
        repo_full_name: pr["repository"]["nameWithOwner"]
            .as_str()
            .map(str::to_owned),
        head_sha: pr["headRefOid"].as_str().map(str::to_owned),
        mergeable: pr["mergeable"].as_str().map(str::to_owned),
        merge_state_status: pr["mergeStateStatus"].as_str().map(str::to_owned),
        review_decision: pr["reviewDecision"].as_str().map(str::to_owned),
        checks_state: pr
            .pointer("/commits/nodes/0/commit/statusCheckRollup/state")
            .and_then(Value::as_str)
            .map(str::to_owned),
    })
}

#[test]
fn linked_pr_cache_and_draft() {
    let legacy = json!({"number":1,"title":"Test","htmlUrl":"url","state":"OPEN"});
    assert!(serde_json::from_value::<LinkedPr>(legacy)
        .unwrap()
        .head_sha
        .is_none());
    let draft = json!({"number":1,"title":"Test","url":"url","state":"OPEN","isDraft":true});
    assert_eq!(parse_linked_pr(&draft).unwrap().state, "DRAFT");
}
