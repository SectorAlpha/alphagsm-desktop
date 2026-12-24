use serde::Serialize;

#[path = "runner_output.rs"]
mod output;
pub(crate) use output::read_output_lines;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunnerLineEvent {
    pub job_id: String,
    pub line: String,
    pub stream: String,
    /// A redrawn progress line: the next one from the same stream replaces it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub replace: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunnerFinishEvent {
    pub job_id: String,
    pub exit_code: Option<i32>,
    /// The user cancelled the job; it did not fail.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub cancelled: bool,
}
