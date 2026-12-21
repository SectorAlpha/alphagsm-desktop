import "@testing-library/jest-dom/vitest";
import { act, renderHook, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { saveGameLogo, useGameArtwork, loadGamePictures, saveGamePicture, subscribeGamePictures, resolveGamePicture } from "./gamePictures";

describe("personal game pictures", () => {
  beforeEach(() => localStorage.clear());
  const image = "data:image/png;base64,aGVsbG8=";
  it("shares a picture between true aliases and keeps different games independent", () => {
    saveGamePicture("tf2", image);
    expect(resolveGamePicture("teamfortress2", loadGamePictures())).toBe(image);
    expect(resolveGamePicture("tf2server", loadGamePictures())).toBe(image);
    expect(resolveGamePicture("tf2cserver", loadGamePictures())).toBeUndefined();
    expect(resolveGamePicture("counterstrike2", loadGamePictures())).toBeUndefined();
  });
  it("persists across reads and resets only the selected game", () => {
    saveGamePicture("tf2", image);
    saveGamePicture("cs2", image);
    saveGamePicture("teamfortress2", null);
    expect(resolveGamePicture("tf2", loadGamePictures())).toBeUndefined();
    expect(resolveGamePicture("counterstrike2", loadGamePictures())).toBe(image);
  });
  it("rejects remote URLs, scripts and malformed records", () => {
    expect(() => saveGamePicture("tf2", "https://example.com/track.jpg")).toThrow();
    expect(() => saveGamePicture("tf2", "data:image/svg+xml,<svg/>")).toThrow();
    localStorage.setItem("alphagsm.gamePictures.v1", '{"tf2":4,"cs2":"javascript:alert(1)"}');
    expect(loadGamePictures()).toEqual({});
  });
  it("notifies views only after saving and unsubscribes", () => {
    const changed=vi.fn();
    const off=subscribeGamePictures(changed);
    saveGamePicture("tf2",image);
    expect(changed).toHaveBeenCalledTimes(1);
    off();
    saveGamePicture("tf2",null);
    expect(changed).toHaveBeenCalledTimes(1);
  });
});


describe("personal logos", () => {
  beforeEach(() => localStorage.clear());
  afterEach(cleanup);
  it("keeps logos and backgrounds independent and restores credits when reset", () => {
    const image = "data:image/png;base64,aGVsbG8=";
    const { result } = renderHook(() => useGameArtwork({ id: "tf2", namespace: null }));
    const original = result.current.officialLogoSrc;
    act(() => saveGamePicture("tf2", image));
    act(() => saveGameLogo("teamfortress2", image));
    expect(result.current.logoSrc).toBe(image);
    expect(result.current.personalLogo).toBe(true);
    act(() => saveGameLogo("tf2", null));
    expect(result.current.logoSrc).toBe(original);
    expect(result.current.personalLogo).toBe(false);
    expect(result.current.src).toBe(image);
    expect(() => saveGameLogo("tf2", "https://example.com/logo.png")).toThrow();
  });
});
