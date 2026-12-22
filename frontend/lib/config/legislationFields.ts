import { BARANGAY_OPTIONS, PDP_PILLAR_GROUPS, PDP_PILLARS, SB_COMMITTEES, SB_MEMBERS } from "./sbOptions";

export enum DocumentType {
  ORDINANCE = "ORDINANCE",
  RESOLUTION = "RESOLUTION",
  APPROPRIATION_ORDINANCE = "APPROPRIATION_ORDINANCE",
}

export const DOCUMENT_TYPE_LABELS: Record<DocumentType, string> = {
  [DocumentType.ORDINANCE]: "Ordinance",
  [DocumentType.RESOLUTION]: "Resolution",
  [DocumentType.APPROPRIATION_ORDINANCE]: "Appropriation Ordinance",
};

export interface FieldRule {
  field: string;
  label: string;
  type: "text" | "date" | "select" | "textarea";
  required: boolean;
  // Fixed choices; a select field without these is left as free text.
  options?: string[];
  // The same choices split into headed groups, when the list is long.
  optionGroups?: { label: string; options: string[] }[];
}

export const LEGISLATION_FIELD_RULES: Record<DocumentType, FieldRule[]> = {
  [DocumentType.ORDINANCE]: [
    { field: "dateEnacted", label: "Date Enacted", type: "date", required: false },
    { field: "classification", label: "Classification", type: "select", required: true },
    { field: "dateApprovedByLCE", label: "Date Approved by LCE", type: "date", required: false },
    { field: "author", label: "Author / Sponsor", type: "select", required: false, options: SB_MEMBERS },
    { field: "proponent", label: "Proponent", type: "select", required: true, options: SB_MEMBERS },
    { field: "committee", label: "Committee Referred", type: "select", required: false, options: SB_COMMITTEES },
    { field: "pdpPillar", label: "PDP Pillar", type: "select", required: false, options: PDP_PILLARS, optionGroups: PDP_PILLAR_GROUPS },
    { field: "barangay", label: "Barangay Covered", type: "select", required: false, options: BARANGAY_OPTIONS },
    { field: "dateEnactedApprovedBySP", label: "Date Enacted/Approved by SP", type: "date", required: false },
    { field: "spResolutionNumber", label: "SP Resolution Number", type: "text", required: false },
    { field: "status", label: "Status", type: "select", required: true },
    { field: "remarks", label: "Remarks", type: "textarea", required: false },
    { field: "onlineLink", label: "Online Link", type: "text", required: false },
  ],
  [DocumentType.RESOLUTION]: [
    { field: "dateAdopted", label: "Date Adopted", type: "date", required: false },
    { field: "classification", label: "Classification", type: "select", required: true },
    { field: "dateApprovedByLCE", label: "Date Approved by LCE", type: "date", required: false },
    { field: "sponsor", label: "Sponsor", type: "select", required: true, options: SB_MEMBERS },
    { field: "committee", label: "Committee Referred", type: "select", required: false, options: SB_COMMITTEES },
    { field: "status", label: "Status", type: "select", required: true },
    { field: "sector", label: "Sector", type: "text", required: false },
    { field: "remarks", label: "Remarks", type: "textarea", required: false },
    { field: "onlineLink", label: "Online Link", type: "text", required: false },
  ],
  [DocumentType.APPROPRIATION_ORDINANCE]: [
    { field: "dateEnacted", label: "Date Enacted", type: "date", required: false },
    { field: "dateApprovedByLCE", label: "Date Approved by LCE", type: "date", required: false },
    { field: "author", label: "Author / Sponsor", type: "select", required: true, options: SB_MEMBERS },
    { field: "committee", label: "Committee Referred", type: "select", required: false, options: SB_COMMITTEES },
    { field: "dateEnactedApprovedBySP", label: "Date Enacted/Approved by SP", type: "date", required: false },
    { field: "spResolutionNumber", label: "SP Resolution Number", type: "text", required: false },
    { field: "status", label: "Status", type: "select", required: true },
    { field: "remarks", label: "Remarks", type: "textarea", required: false },
    { field: "onlineLink", label: "Online Link", type: "text", required: false },
  ],
};

export const ALWAYS_REQUIRED_FIELDS = ["documentNumber", "year", "title", "documentType"];

export function getRelevantFieldsForType(type: DocumentType): FieldRule[] {
  return LEGISLATION_FIELD_RULES[type] || [];
}
