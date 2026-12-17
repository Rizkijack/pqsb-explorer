import type { PqsbRegistryRow } from "../lib/types";
import { Badge } from "./ui";

/**
 * Provenance, external verification and manual review are independent facts.
 * Never collapse them into a single generic "verified" label.
 */
export function PqsbStateBadges({ row }: { row: PqsbRegistryRow }) {
  const paper = row.paper_verified ?? Boolean(row.verified);
  const external = row.external_verified;
  const falsePositive = row.review_status === "false_positive";
  const underReview = row.review_status === "under_review";

  return (
    <span className="badge-row">
      {paper ? (
        <Badge tone="green" title="Published in the PQSB paper; no external qsb2 run is implied">
          paper verified
        </Badge>
      ) : null}
      {external ? (
        <Badge tone="blue" title={row.external_verifier_version ? `qsb2 ${row.external_verifier_version}` : "qsb2 sidecar"}>
          externally verified
        </Badge>
      ) : null}
      {falsePositive ? <Badge tone="red">false positive</Badge> : null}
      {underReview && !falsePositive ? <Badge tone="amber">under review</Badge> : null}
      {!paper && !external && !falsePositive && !underReview ? <Badge tone="amber">candidate</Badge> : null}
    </span>
  );
}