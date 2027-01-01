import { describe, expect, it } from "vitest";
import { firstMissingRequired } from "./onboardingFields";

const fields = [
  { name: "student_type", label: "Learning Track", type: "dropdown", required: true },
  { name: "full_name", label: "Full Name", type: "text", required: true },
  { name: "state", label: "State", type: "text", required: false },
  { name: "pincode", label: "Pincode", type: "text", required: true },
  { name: "agree", label: "Terms", type: "checkbox", required: true },
  { name: "parent_contact", label: "Parent contact", type: "text", required: false },
];

describe("firstMissingRequired", () => {
  it("skips optional fields and the track", () => {
    expect(firstMissingRequired(fields, { full_name: "Anu", pincode: "686582", agree: true })).toBeNull();
  });
  it("reports a blank or whitespace required field", () => {
    expect(firstMissingRequired(fields, { full_name: "  ", pincode: "1", agree: true })?.name).toBe("full_name");
    expect(firstMissingRequired(fields, { full_name: "Anu", agree: true })?.name).toBe("pincode");
  });
  it("needs a ticked required checkbox", () => {
    expect(firstMissingRequired(fields, { full_name: "Anu", pincode: "1", agree: false })?.name).toBe("agree");
  });
});
