import { campaignOpenTokenPattern, classifyCampaignOpen, emailOpenPixelResponse } from "@/lib/campaign-open-tracking-server";
import { quoteHistoryEnabled, quoteHistoryRepository } from "@/lib/quote-history/server";

export function HEAD() {
  return emailOpenPixelResponse(true);
}

export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (quoteHistoryEnabled() && campaignOpenTokenPattern.test(token) && classifyCampaignOpen(request.headers) === "likely") {
    try {
      await quoteHistoryRepository().recordEmailOpen(token);
    } catch {
      console.error("Quote email open tracking write failed.");
    }
  }
  return emailOpenPixelResponse();
}
