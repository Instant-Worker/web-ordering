import type { ClaimResult, PrintReport, SpoolerApi, SpoolerJob } from "@/lib/printing/spooler";
import type { CounterClient } from "./api";

/** The print-job endpoints of the Counter API, in the shape the spooler needs. */
export function spoolerApi(client: CounterClient): SpoolerApi {
  return {
    listJobs: () => client.get<SpoolerJob[]>("print-jobs"),
    claim: (jobId, key, manual) => client.send<ClaimResult>("POST", `print-jobs/${jobId}/claim`, { manual }, key),
    report: (jobId, report: PrintReport, key) => client.send("PATCH", `print-jobs/${jobId}`, report, key),
    resolve: (jobId, input, key) => client.send("POST", `print-jobs/${jobId}/resolve`, input, key),
  };
}
