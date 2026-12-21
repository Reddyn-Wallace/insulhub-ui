import { it, expect } from "vitest";
import { bookingFor, type Planning } from "../booking";
import { parseInstallMeta } from "../install-planning";

it("only honours a final check for its own visit and NZ date", () => {
  const plan: Planning = {status:"booked", bookings:{
    "visit:a":{status:"confirmed", date:"2027-01-22", confirmedBy:"Staff", confirmedAt:"2027-01-21T01:00:00Z"},
  }};
  expect(bookingFor(plan, "2027-01-21T19:00:00Z", "a").status).toBe("confirmed");
  expect(bookingFor(plan, "2027-01-22", "b").status).toBe("booked");
  expect(bookingFor(plan, "2027-01-23", "a").status).toBe("pencilled");
  expect(bookingFor(plan, null, "a").status).toBe("pencilled");
});

it("treats old confirmations as bookings and never assumes missing status is confirmed", () => {
  expect(bookingFor({status:"confirmed"}, "2027-01-22").status).toBe("booked");
  expect(parseInstallMeta("[INSTALL_META]\nstatus: confirmed\n[/INSTALL_META]").status).toBe("booked");
  expect(parseInstallMeta("").status).toBe("pencilled");
  expect(parseInstallMeta("[INSTALL_META]\nstatus: unknown\n[/INSTALL_META]").status).toBe("pencilled");
});
