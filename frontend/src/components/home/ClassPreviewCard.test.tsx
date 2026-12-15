import { describe, it, expect } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import ClassPreviewCard from "./ClassPreviewCard";

const PREVIEW = {
  preview_video_url: "https://media.example.test/homepage/preview/class.mp4?sig=1",
  preview_title: "Bharatanatyam Beginners",
  preview_subtitle: "By Teacher A",
  preview_button_text: "Enquire on WhatsApp",
  preview_button_link: "https://wa.me/910000000000",
};

describe("ClassPreviewCard", () => {
  it("shows a picture and no play button until a clip is uploaded", () => {
    const { container } = render(<ClassPreviewCard preview={{ preview_video_url: null }} />);
    expect(container.querySelector("video")).toBeNull();
    expect(container.querySelector("img")).toHaveAttribute("src", "/img/banner.jpg");
    expect(screen.queryByRole("button", { name: /Watch the class preview/ })).toBeNull();
    expect(screen.getByText("Adavu Fundamentals")).toBeInTheDocument();
  });

  it("loops the clip silently; play opens it with sound and the enquiry button", () => {
    const { container } = render(<ClassPreviewCard preview={PREVIEW} />);
    const loop = container.querySelector("video")!;
    expect(loop).toHaveAttribute("src", PREVIEW.preview_video_url);
    expect(loop.muted).toBe(true);
    expect(screen.getByText("Bharatanatyam Beginners")).toBeInTheDocument();
    expect(screen.getByText("By Teacher A")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Watch the class preview with sound" }));
    const dialog = screen.getByRole("dialog", { name: "Bharatanatyam Beginners" });
    const player = dialog.querySelector("video")!;
    expect(player).toHaveAttribute("controls");
    expect(player.muted).toBe(false);
    const enquire = within(dialog).getByRole("link", { name: /Enquire on WhatsApp/ });
    expect(enquire).toHaveAttribute("href", PREVIEW.preview_button_link);
    expect(enquire).toHaveAttribute("target", "_blank");
    expect(within(dialog).getByRole("link", { name: "See courses" })).toHaveAttribute("href", "/courses");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("hides the enquiry button when no link is set", () => {
    render(<ClassPreviewCard preview={{ ...PREVIEW, preview_button_link: "" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Watch the class preview with sound" }));
    expect(screen.queryByRole("link", { name: /Enquire/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
