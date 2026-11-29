"use client";

import React from "react";
import { PanelLeft, Code2, Eye, Sun, Moon } from "lucide-react";
import { LotUser } from "@/lib/authClient";

interface HeaderProps {
  isSidebarOpen: boolean;
  onToggleSidebar: () => void;
  showPreviewButton?: boolean;
  isPreviewOpen?: boolean;
  onTogglePreview?: () => void;
  theme?: "dark" | "light";
  onToggleTheme?: () => void;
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
  onToggleTheme,
}) => {
  return (
    <header className="absolute top-0 left-0 right-0 z-30 flex items-center justify-between w-full px-4 sm:px-6 py-3 min-h-[60px] bg-black/45 supports-[backdrop-filter]:bg-black/35 backdrop-blur-xl border-b border-white/[0.08]">
      {/* Always Visible: Toggle Sidebar Button & Detailed High-Res LOT Logo */}
      <div className="flex items-center space-x-3.5">
        <button
          onClick={onToggleSidebar}
          aria-label="Toggle Sidebar"
          className="text-zinc-200 hover:text-white transition-colors focus:outline-none p-1.5 rounded-lg hover:bg-white/[0.08] active:scale-95"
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
          <span className="font-bold text-xl tracking-tight text-white font-sans">
            LOT
          </span>
        </div>
      </div>

      {/* Right side: Contextual Code | Preview (only when code/app active) + Dark/Light Theme Switch */}
      <div className="flex items-center gap-2.5">
        {showPreviewButton && onTogglePreview && (
          <button
            type="button"
            onClick={onTogglePreview}
            className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors ${
              isPreviewOpen
                ? "bg-white/[0.12] border-white/25 text-white"
                : "bg-white/[0.04] border-white/10 text-zinc-300 hover:text-white hover:border-white/20"
            }`}
            title="Toggle ( Code | Preview ) Web & Android Sandbox"
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>Code | Preview</span>
            <Eye className="w-3.5 h-3.5" />
          </button>
        )}

        {onToggleTheme && (
          <button
            type="button"
            role="switch"
            aria-checked={theme === "light"}
            aria-label="Switch Dark or Light theme"
            onClick={onToggleTheme}
            className="inline-flex items-center gap-2 px-2.5 py-1 rounded-full border border-white/10 bg-white/[0.06] hover:border-white/25 text-xs font-medium text-zinc-100 transition-colors"
            title={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
          >
            <span className="flex items-center justify-center">
              {theme === "dark" ? (
                <Moon className="w-3.5 h-3.5 text-zinc-200" />
              ) : (
                <Sun className="w-3.5 h-3.5 text-amber-400" />
              )}
            </span>
            <span className="text-[11px]">{theme === "dark" ? "Dark" : "Light"}</span>
            <span
              aria-hidden="true"
              className={`w-7 h-4 rounded-full p-0.5 flex items-center transition-colors ${
                theme === "light" ? "bg-zinc-300 justify-end" : "bg-zinc-800 justify-start"
              }`}
            >
              <span className="w-3 h-3 rounded-full bg-white" />
            </span>
          </button>
        )}
      </div>
    </header>
  );
};
