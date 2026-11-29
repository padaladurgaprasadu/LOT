"use client";

import React from "react";
import { PanelLeft, Code2, Eye } from "lucide-react";
import { LotUser } from "@/lib/authClient";

interface HeaderProps {
  isSidebarOpen: boolean;
  onToggleSidebar: () => void;
  showPreviewButton?: boolean;
  isPreviewOpen?: boolean;
  onTogglePreview?: () => void;
  theme?: "dark" | "light";
  user?: LotUser | null;
  onOpenAuth?: () => void;
  onLogout?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  isSidebarOpen: _isSidebarOpen,
  onToggleSidebar,
  showPreviewButton = false,
  isPreviewOpen = false,
  onTogglePreview,
  theme = "dark",
}) => {
  const isLight = theme === "light";

  return (
    <header
      className={`pointer-events-none absolute top-0 left-0 right-0 z-30 flex items-center justify-between w-full px-4 sm:px-6 pt-3 pb-4 min-h-[58px] transition-colors ${
        isLight
          ? "bg-gradient-to-b from-white/55 via-white/15 to-transparent"
          : "bg-gradient-to-b from-black/50 via-black/10 to-transparent"
      }`}
    >
      {/* Left: Sidebar Toggle & LOT Brand */}
      <div className="pointer-events-auto flex items-center space-x-3.5">
        <button
          onClick={onToggleSidebar}
          aria-label="Toggle Sidebar"
          className={`transition-colors focus:outline-none p-1.5 rounded-lg active:scale-95 ${
            isLight
              ? "text-zinc-800 hover:text-black hover:bg-black/5"
              : "text-zinc-200 hover:text-white hover:bg-white/[0.08]"
          }`}
          title="Toggle Sidebar"
        >
          <PanelLeft className="w-5 h-5" />
        </button>

        <div className="flex items-center space-x-3 select-none">
          <img
            src="/lot-logo.png"
            alt="LOT Logo"
            className="w-10 h-10 sm:w-11 sm:h-11 object-contain contrast-125 brightness-110 transition-all duration-200"
            loading="eager"
          />
          <span
            className={`font-bold text-xl tracking-tight font-sans ${
              isLight ? "text-zinc-900" : "text-white"
            }`}
          >
            LOT
          </span>
        </div>
      </div>

      {/* Right: Contextual Code | Preview only when active (no theme switch at top right) */}
      <div className="pointer-events-auto flex items-center gap-2.5">
        {showPreviewButton && onTogglePreview && (
          <button
            type="button"
            onClick={onTogglePreview}
            className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors ${
              isPreviewOpen
                ? "bg-white/[0.12] border-white/25 text-white"
                : "bg-black/30 border-white/10 text-zinc-200 hover:text-white hover:border-white/20"
            }`}
            title="Toggle ( Code | Preview ) Web & Android Sandbox"
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>Code | Preview</span>
            <Eye className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </header>
  );
};
