// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AddressAutocomplete from "@/components/AddressAutocomplete";

const address = { housenumber: "55", street: "Cable Street", district: "Te Aro",
    city: "Wellington", postcode: "6011", countrycode: "NZ" };
const success = () => Response.json({ features: [{ properties: address }, { properties: address }] });
const wait = (ms = 400) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const lookup = vi.fn();

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", lookup.mockReset());
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

function setup() {
    const onChange = vi.fn();
    const onSelectAddress = vi.fn();
    render(<AddressAutocomplete value="55 Cable Street" {...{ onChange, onSelectAddress }} />);
    return { input: screen.getByRole("textbox"), onChange, onSelectAddress };
}

it("looks up an unchanged address on focus and only fills fields after selection", async () => {
    lookup.mockImplementation(success);
    const { input, onChange, onSelectAddress } = setup();
    await wait();
    expect(lookup).not.toHaveBeenCalled();
    fireEvent.focus(input);
    await wait();
    const params = new URL(lookup.mock.calls[0][0]).searchParams;
    expect(params.get("countrycode")).toBe("NZ");
    expect(params.get("q")).toBe("55 Cable Street");
    expect(onChange).not.toHaveBeenCalled();
    expect(onSelectAddress).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Cable Street/ }));
    expect(onSelectAddress).toHaveBeenCalledWith({ streetAddress: "55 Cable Street",
        suburb: "Te Aro", city: "Wellington", postCode: "6011" });
    await wait();
    expect(lookup).toHaveBeenCalledTimes(1);
});

it("distinguishes service errors from no matches and retries without changing the address", async () => {
    lookup.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(Response.json({ features: [] }));
    const { input, onChange } = setup();
    fireEvent.focus(input);
    await wait();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await wait();
    expect(screen.getByText(/No NZ matches/)).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
});

it("cancels pending searches on dismissal and times out a stalled retry", async () => {
    lookup.mockImplementation(() => new Promise(() => {}));
    const { input } = setup();
    fireEvent.focus(input);
    await wait();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(lookup.mock.calls[0][1].signal.aborted).toBe(true);
    fireEvent.click(input);
    await wait(8500);
    expect(screen.getByText(/Address search unavailable/)).toBeTruthy();
    fireEvent.blur(input);
    expect(screen.queryByRole("status")).toBeNull();
});
