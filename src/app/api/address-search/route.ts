import type { NextRequest } from "next/server";
import { requireInsulhubAuth } from "@/lib/insulhub-auth";

export async function POST(request: NextRequest) {
    const unauthorized = await requireInsulhubAuth(request);
    if (unauthorized) return unauthorized;

    const body = await request.json().catch(() => null);
    const query = typeof body?.q === "string" ? body.q.trim() : "";
    if (query.length < 3 || query.length > 250) return new Response(null, { status: 400 });

    const params = new URLSearchParams({
        q: query, countrycode: "NZ", limit: "12", lat: "-41.2865", lon: "174.7762",
    });
    try {
        const response = await fetch(`https://photon.komoot.io/api/?${params}`, {
            cache: "no-store",
            redirect: "error",
            signal: AbortSignal.any([request.signal, AbortSignal.timeout(5000)]),
            headers: { "User-Agent": "InsulHub/1.0 (https://insulhub-ui.vercel.app)" },
        });
        if (!response.ok) return new Response(null, { status: 502 });
        const data = await response.json();
        if (!Array.isArray(data?.features)) return new Response(null, { status: 502 });
        return Response.json({ features: data.features.slice(0, 12) }, {
            headers: { "Cache-Control": "private, no-store" },
        });
    } catch {
        return new Response(null, { status: 502 });
    }
}
