import { firstNameForMerge } from "./communication-merge-fields";

// Also used by the one-per-job index in job-email-schema.sql.
export const reviewTitle = "Google review · Feedback call";
export const reviewUrl = "https://g.page/r/CaxkTWeFuuTFEAI/review";
export const reviewSubject = "Insulmax Wellington - Google Review";

export function reviewBody(name: string) {
  return `Hi ${firstNameForMerge(name) || "there"},

Thanks for being willing to leave us a Google review. It only takes 30 seconds but really helps us as a local business, especially when other homeowners are deciding who to trust.

You can leave the review here: ${reviewUrl}

Thanks again and have a great day,`;
}
