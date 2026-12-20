"use client";

import React, { useState, useRef, useEffect } from "react";
import { PanelLeft, Code2, Eye, LogOut, SquarePen, FileText } from "lucide-react";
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
  onNewChat?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  isSidebarOpen: _isSidebarOpen,
  onToggleSidebar,
  showPreviewButton = false,
  isPreviewOpen = false,
  onTogglePreview,
  theme = "dark",
  user,
  onLogout,
  onNewChat,
}) => {
  const isLight = theme === "light";
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  return (
    <header
      style={{ paddingTop: "max(0.625rem, env(safe-area-inset-top, 0px))" }}
      className={`relative shrink-0 z-30 flex items-center justify-between w-full px-3 sm:px-6 pb-2.5 min-h-[54px] sm:min-h-[58px] backdrop-blur-xl border-b transition-colors ${
        isLight
          ? "bg-white/65 supports-[backdrop-filter]:bg-white/50 border-black/[0.08]"
          : "bg-black/60 supports-[backdrop-filter]:bg-black/45 border-white/[0.08]"
      }`}
    >
      {/* Left: Sidebar Toggle & LOT Brand */}
      <div className="flex items-center space-x-2.5 sm:space-x-3.5 min-w-0">
        <button
          onClick={onToggleSidebar}
          aria-label="Toggle Sidebar"
          className={`transition-colors focus:outline-none p-1.5 rounded-lg active:scale-95 shrink-0 ${
            isLight
              ? "text-zinc-800 hover:text-black hover:bg-black/5"
              : "text-zinc-200 hover:text-white hover:bg-white/[0.08]"
          }`}
          title="Toggle Sidebar"
        >
          <PanelLeft className="w-5 h-5" />
        </button>

        <div className="flex items-center space-x-2 sm:space-x-3 select-none min-w-0">
          <img
            src="/lot-logo.png"
            alt="LOT Logo"
            className={`w-8 h-8 sm:w-9 sm:h-9 object-contain transition-all duration-200 shrink-0 ${
              isLight ? "invert" : ""
            }`}
            loading="eager"
          />
          <span
            className={`font-bold text-lg sm:text-xl tracking-tight font-sans truncate ${
              isLight ? "text-zinc-900" : "text-white"
            }`}
          >
            LOT
          </span>
        </div>
      </div>

      {/* Right: Contextual Code | Preview & Visible Sign Out */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        {showPreviewButton && onTogglePreview && (
          <button
            type="button"
            onClick={onTogglePreview}
            className={`inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-lg border text-[11px] sm:text-xs font-medium transition-colors ${
              isPreviewOpen
                ? "bg-white/[0.12] border-white/25 text-white"
                : "bg-white/[0.04] border-white/10 text-zinc-300 hover:text-white hover:border-white/20"
            }`}
            title="Toggle ( Code | Preview ) Web & Android Sandbox"
          >
            <Code2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Code | Preview</span>
            <Eye className="w-3.5 h-3.5" />
          </button>
        )}
        <div className="relative" ref={menuRef}>
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            aria-label="More options"
            aria-expanded={menuOpen}
            className={`min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] flex items-center justify-center rounded-lg border transition-colors ${
              isLight
                ? "bg-black/[0.04] border-black/10 text-zinc-700 hover:text-black"
                : "bg-white/[0.04] border-white/10 text-zinc-300 hover:text-white hover:border-white/25"
            }`}
            title="More options"
          >
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="5" cy="12" r="1.75" />
              <circle cx="12" cy="12" r="1.75" />
              <circle cx="19" cy="12" r="1.75" />
            </svg>
          </button>
          {menuOpen && (
            <div className="absolute right-0 mt-1.5 w-48 rounded-xl border border-zinc-800 bg-[#121215] py-1 z-50">
              {onNewChat && (
                <button
                  type="button"
                  onClick={() => {
                    onNewChat();
                    setMenuOpen(false);
                  }}
                  className="w-full min-h-[44px] sm:min-h-[36px] flex items-center gap-2.5 px-3 py-2 text-xs text-zinc-300 hover:text-white hover:bg-white/[0.06] text-left"
                >
                  <SquarePen className="w-3.5 h-3.5" />
                  <span>New Chat</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  window.print();
                }}
                className="w-full min-h-[44px] sm:min-h-[36px] flex items-center gap-2.5 px-3 py-2 text-xs text-zinc-300 hover:text-white hover:bg-white/[0.06] text-left"
              >
                <FileText className="w-3.5 h-3.5" />
                <span>Print / Save PDF</span>
              </button>
              {user && onLogout && (
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onLogout();
                  }}
                  className="w-full min-h-[44px] sm:min-h-[36px] flex items-center gap-2.5 px-3 py-2 text-xs text-zinc-300 hover:text-white hover:bg-white/[0.06] text-left border-t border-zinc-800/80"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign out</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
