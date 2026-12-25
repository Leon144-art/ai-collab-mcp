import type { summary } from './manager.js';
import type { ResultView } from './result-view.js';

type Report = ReturnType<typeof summary> & Partial<ResultView & {
  result: string;
  result_included: boolean;
  result_truncated: boolean;
  output_offset: number;
  output_total_chars: number;
  next_offset: number | null;
  cancellation_requested: boolean;
}>;

// Presentation only: stored task data, policy checks and detailed reports stay intact.
export function taskResponse(report: Report, listItem = false, explicitBody = false) {
  const response: Record<string, unknown> = { task_id: report.task_id, status: report.status };
  if (listItem) response.provider = report.provider;
  if (listItem && report.session_name) response.session_name = report.session_name;
  if (report.progress) response.progress = report.progress;
  const duplicate = report.error && report.error === report.result;
  if (report.error && !(explicitBody && duplicate)) {
    const limit = listItem ? 128 : 384;
    if (report.error.length <= limit) response.error = report.error;
    else {
      response.error = report.error.slice(0, limit).replace(/[\uD800-\uDBFF]$/, '') + '…';
      response.error_truncated = true;
    }
  }
  if (report.result && (explicitBody || !duplicate)) response.result = report.result;
  if (report.cancellation_requested !== undefined) response.cancellation_requested = report.cancellation_requested;
  if (report.result_index) {
    response.output_total_chars = report.output_total_chars;
    response.result_index = report.result_index;
    response.result_notice = report.result_notice;
  }
  if (report.selected_sections) response.selected_sections = report.selected_sections;
  if (report.result_truncated) {
    response.result_truncated = true;
    response.output_total_chars = report.output_total_chars;
    response.next_offset = report.next_offset;
    response.output_offset = report.output_offset;
  } else if (report.result_included === false && report.output_total_chars) {
    response.output_total_chars = report.output_total_chars;
  }
  return response;
}
