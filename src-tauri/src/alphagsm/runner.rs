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
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunnerFinishEvent {
    pub job_id: String,
    pub exit_code: Option<i32>,
}
