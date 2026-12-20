import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ConsolePanel } from "./ConsolePanel";
afterEach(cleanup);
it("follows new output while retaining the operator's scroll position when reading history", () => {
  const { rerender } = render(<ConsolePanel output="first line" connected />);
  const output = screen.getByLabelText("Console output");
  Object.defineProperty(output, "scrollHeight", { configurable: true, value: 1000 });
  Object.defineProperty(output, "clientHeight", { configurable: true, value: 200 });
  rerender(<ConsolePanel output="first line\nnew response" connected />);
  expect(output.scrollTop).toBe(800);
  fireEvent.scroll(output, { target: { scrollTop: 100 } });
  rerender(<ConsolePanel output="first line\nnew response\nnewest response" connected />);
  expect(output.scrollTop).toBe(100);
  fireEvent.click(screen.getByRole("button", { name: "Jump to latest output" }));
  expect(output.scrollTop).toBe(800);
});
