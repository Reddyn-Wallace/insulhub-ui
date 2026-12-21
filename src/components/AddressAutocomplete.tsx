import { useState, useEffect, useRef } from "react";

interface AddressDetails {
    streetAddress: string;
    suburb: string;
    city: string;
    postCode: string;
}

interface AddressAutocompleteProps {
    value: string;
    onChange: (value: string) => void;
    onSelectAddress: (details: AddressDetails) => void;
    placeholder?: string;
    className?: string;
    id?: string;
    disabled?: boolean;
    maxLength?: number;
    "aria-invalid"?: boolean;
    "aria-describedby"?: string;
}

interface PhotonFeature {
    properties: {
        housenumber?: string;
        street?: string;
        name?: string;
        suburb?: string;
        district?: string;
        city?: string;
        county?: string;
        state?: string;
        postcode?: string;
        country?: string;
        countrycode?: string;
    };
}

export default function AddressAutocomplete({
    value,
    onChange,
    onSelectAddress,
    placeholder = "Search for an address...",
    className = "",
    ...inputProps
}: AddressAutocompleteProps) {
    const inputRef = useRef<HTMLInputElement>(null);
    const [results, setResults] = useState<PhotonFeature[]>([]);
    const [active, setActive] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const [status, setStatus] = useState<"idle" | "loading" | "empty" | "error">("idle");
    const query = (value || "").trim();

    useEffect(() => {
        setResults([]);
        setStatus("idle");
        if (!active || inputProps.disabled || query.length < 3) return;

        const controller = new AbortController();
        let timeout: ReturnType<typeof setTimeout> | undefined;
        const timer = setTimeout(async () => {
            setStatus("loading");
            timeout = setTimeout(() => {
                controller.abort();
                setStatus("error");
            }, 8000);
            try {
                const params = new URLSearchParams({
                    q: query, countrycode: "NZ", limit: "12", lat: "-41.2865", lon: "174.7762",
                });
                const signal = controller.signal;
                // Staff can avoid cross-origin browser restrictions. Keep direct
                // lookup available for partner forms and transient server errors.
                let token: string | null = null;
                try { token = window.localStorage?.getItem("token"); } catch { /* Storage may be disabled. */ }
                const server = token ? await fetch("/api/address-search", {
                    method: "POST", signal, redirect: "error",
                    headers: { "Content-Type": "application/json", "x-access-token": token },
                    body: JSON.stringify({ q: query }),
                }).catch(() => null) : null;
                if (signal.aborted) return;
                const res = server?.ok ? server : await fetch(`https://photon.komoot.io/api/?${params}`, { signal });
                if (!res.ok) throw new Error("Address search unavailable");
                const data = await res.json();
                if (controller.signal.aborted) return;
                if (!Array.isArray(data?.features)) throw new Error("Invalid address response");

                const seen = new Set<string>();
                const matches = data.features.filter(({ properties: p }: PhotonFeature) => {
                    if (!p || !(p.street || p.name)) return false;
                    if (p.countrycode ? p.countrycode.toUpperCase() !== "NZ"
                        : p.country && !/^(new zealand|nz)$/i.test(p.country)) return false;
                    const key = JSON.stringify([p.housenumber, p.street || p.name, p.suburb || p.district,
                        p.city || p.county || p.state, p.postcode]);
                    if (seen.has(key)) return false;
                    seen.add(key);
                    return true;
                });
                setResults(matches.slice(0, 5));
                setStatus(matches.length ? "idle" : "empty");
            } catch {
                if (!controller.signal.aborted) setStatus("error");
            } finally {
                clearTimeout(timeout);
            }
        }, 350);

        return () => {
            clearTimeout(timer);
            clearTimeout(timeout);
            controller.abort();
        };
    }, [query, active, attempt, inputProps.disabled]);

    const handleSelect = (feature: PhotonFeature) => {
        const p = feature.properties;

        // Format the display string
        const parts = [];
        if (p.housenumber) parts.push(p.housenumber);
        if (p.street) parts.push(p.street);
        if (!p.street && p.name) parts.push(p.name);

        const streetAddress = parts.join(" ");

        // Attempt to extract fields
        const details: AddressDetails = {
            streetAddress: streetAddress,
            suburb: p.suburb || p.district || "",
            city: p.city || p.county || p.state || "",
            postCode: p.postcode || "",
        };

        setActive(false);
        onChange(streetAddress);
        onSelectAddress(details);
    };

    return (
        <div className="relative"
            onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) setActive(false);
            }}
            onKeyDown={(event) => { if (event.key === "Escape") setActive(false); }}
        >
            <input
                {...inputProps}
                ref={inputRef}
                autoComplete="off"
                type="text"
                value={value || ""}
                onChange={(event) => {
                    setActive(true);
                    onChange(event.target.value);
                }}
                onFocus={() => setActive(true)}
                onClick={() => setActive(true)}
                placeholder={placeholder}
                className={className}
            />

            {active && results.length > 0 && (
                <ul className="absolute z-10 w-full bg-white border border-gray-200 shadow-lg rounded-lg mt-1 max-h-60 overflow-y-auto">
                    {results.map((r, i) => {
                        const p = r.properties;
                        const displayName = [
                            p.housenumber,
                            p.street || p.name,
                            p.suburb || p.district,
                            p.city || p.county || p.state,
                            p.postcode,
                        ]
                            .filter(Boolean)
                            .join(", ");

                        return (
                            <li
                                key={i}
                                className="px-4 py-2 hover:bg-orange-50 cursor-pointer text-sm text-gray-700 border-b last:border-0 border-gray-100"
                            >
                                <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => handleSelect(r)} className="w-full text-left py-1">{displayName}
                                {p.country && <span className="text-xs text-gray-400 block">{p.country}</span>}</button>
                            </li>
                        );
                    })}
                </ul>
            )}
            {active && status === "empty" && (
                <p role="status" className="mt-1 text-xs text-gray-600">
                    No NZ matches. Try adding the suburb or enter the address manually.
                </p>
            )}
            {active && status === "error" && (
                <div role="status" className="mt-1 text-xs text-gray-700">
                    Address search unavailable. Enter manually or{" "}
                    <button type="button" className="font-medium underline"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => { inputRef.current?.focus(); setAttempt((n) => n + 1); }}>Try again</button>
                </div>
            )}
            {active && status === "loading" && (
                <div role="status" aria-label="Searching addresses" className="absolute right-3 top-2.5">
                    <svg className="animate-spin h-5 w-5 text-gray-400" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                    </svg>
                </div>
            )}
        </div>
    );
}
