import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import CertificateIssuingSwitch from "./CertificateIssuingSwitch";

const fetchMock = vi.fn();

function reply(body: unknown) {
  return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response);
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

describe("CertificateIssuingSwitch", () => {
  it("shows issuing is off and turns it on only after confirming", async () => {
    fetchMock.mockImplementationOnce(() => reply({ issuing_enabled: false }));
    render(<CertificateIssuingSwitch />);
    expect(await screen.findByText("Certificate issuing is off")).toBeTruthy();

    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole("button", { name: "Turn on issuing" }));
    expect(confirm).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    confirm.mockReturnValueOnce(true);
    fetchMock.mockImplementationOnce(() => reply({ issuing_enabled: true }));
    fireEvent.click(screen.getByRole("button", { name: "Turn on issuing" }));
    expect(await screen.findByText("Certificate issuing is on")).toBeTruthy();
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toContain("/api/courses/admin/certificate-settings/");
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body)).toEqual({ issuing_enabled: true });
  });

  it("shows the error when the setting cannot be loaded", async () => {
    fetchMock.mockImplementationOnce(() => Promise.reject(new Error("offline")));
    render(<CertificateIssuingSwitch />);
    await waitFor(() => expect(screen.getByText(/No connection/)).toBeTruthy());
    expect(screen.queryByRole("button")).toBeNull();
  });
});
