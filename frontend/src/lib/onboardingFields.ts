export interface OnboardingFieldRule {
  name: string;
  label: string;
  type: string;
  required: boolean;
}

/**
 * The first field marked Required in Admin > Onboarding Fields that is still empty
 * (a blank/whitespace answer, or an unticked checkbox). Optional fields are never
 * reported. The learning track is chosen on step 1, so it is skipped here.
 */
export function firstMissingRequired<T extends OnboardingFieldRule>(
  fields: T[],
  formData: Record<string, unknown>,
): T | null {
  for (const f of fields) {
    if (!f.required || f.name === "student_type") continue;
    const value = formData[f.name];
    if (f.type === "checkbox") {
      if (value !== true) return f;
    } else if (value === undefined || value === null || String(value).trim() === "") {
      return f;
    }
  }
  return null;
}
