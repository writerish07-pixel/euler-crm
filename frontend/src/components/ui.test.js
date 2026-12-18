/**
 * @jest-environment jsdom
 */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Table, PANEL_MAX_H } from "./ui";

test("tables keep a fixed box and scroll inside by default", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  await act(async () => {
    createRoot(host).render(
      <Table
        columns={[{ key: "n", label: "N" }]}
        rows={Array.from({ length: 40 }, (_, i) => ({ n: i }))}
        rowKey="n"
      />,
    );
  });
  const pane = host.querySelector('[data-testid="table-scroll"]');
  expect(pane).toBeTruthy();
  expect(pane.style.maxHeight).toBe(PANEL_MAX_H);
  expect(pane.className).toContain("overflow-y-auto");
  host.remove();
});

test("tables can opt out of the height cap", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  await act(async () => {
    createRoot(host).render(
      <Table
        columns={[{ key: "n", label: "N" }]}
        rows={[{ n: 1 }]}
        rowKey="n"
        maxHeight={false}
      />,
    );
  });
  const pane = host.querySelector('[data-testid="table-scroll"]');
  expect(pane.style.maxHeight).toBe("");
  host.remove();
});

test("tables can use an explicit internal height cap", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  await act(async () => {
    createRoot(host).render(
      <Table
        columns={[{ key: "n", label: "N" }]}
        rows={[{ n: 1 }]}
        rowKey="n"
        maxHeight={PANEL_MAX_H}
      />,
    );
  });
  const pane = host.querySelector('[data-testid="table-scroll"]');
  expect(pane.style.maxHeight).toBe(PANEL_MAX_H);
  host.remove();
});
