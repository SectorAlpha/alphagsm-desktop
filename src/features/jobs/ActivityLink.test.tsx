import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityLink } from "./ActivityLink";
import { appendJobLine, createJobRecord, type JobRecord } from "./jobStore";

const jobs = vi.hoisted(() => ({ activeJobs: [] as JobRecord[] }));
vi.mock("./useJobStream", () => ({ useSharedJobs: () => jobs }));
afterEach(cleanup);
beforeEach(() => { jobs.activeJobs = []; });

describe("Activity link", () => {
  it("opens the specific running job and shows its actual progress", () => {
    const job = appendJobLine(createJobRecord("create", {serverId:"main"}), "43% downloaded");
    jobs.activeJobs = [job];
    render(<MemoryRouter initialEntries={["/games?scenario=local"]}><ActivityLink /></MemoryRouter>);
    const link = screen.getByRole("link", {name:/Downloads & Activity/});
    expect(link).toHaveAttribute("href", `/jobs?scenario=local#activity-${job.id}`);
    expect(link).toHaveTextContent(/43%/);
  });
  it("summarizes multiple jobs without mixing their percentages", () => {
    jobs.activeJobs = [appendJobLine(createJobRecord("create"), "43%"), createJobRecord("setup")];
    render(<MemoryRouter><ActivityLink /></MemoryRouter>);
    const link = screen.getByRole("link", {name:/Downloads & Activity/});
    expect(link).toHaveTextContent("2 active");
    expect(link).not.toHaveTextContent("%");
  });
});
