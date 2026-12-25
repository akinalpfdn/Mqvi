import { render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import AppVersion from "./AppVersion";

afterEach(() => { vi.unstubAllGlobals(); });

it("should show the version the build was made from", () => {
  vi.stubGlobal("__APP_VERSION__", "9.8.7");
  expect(render(<AppVersion />).container).toHaveTextContent("mqvi v9.8.7");
});

it("should show nothing when the build knows no version", () => {
  vi.stubGlobal("__APP_VERSION__", "");
  expect(render(<AppVersion />).container).toBeEmptyDOMElement();
});
