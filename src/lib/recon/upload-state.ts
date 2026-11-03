/** What the upload form shows after a preview or an import (ADR-089 part b). Plain data from the server action. */
export interface UploadState {
  error?: string;
  preview?: {
    rowCount: number;
    okCount: number;
    errorCount: number;
    sample: { row: number; orderId: string | null; transactionId: string | null; gross: number; fee: number | null; net: number | null; settledOn: string | null }[];
    errors: { row: number; reason: string }[];
  };
  result?: {
    duplicateAt: string | null;
    rowCount: number;
    added: number;
    skipped: number;
    errorCount: number;
    errors: { row: number; reason: string }[];
  };
}
