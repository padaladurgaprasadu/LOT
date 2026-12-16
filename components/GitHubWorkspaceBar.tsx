// components/GitHubWorkspaceBar.tsx
"use client";

import React, { useState } from 'react';
import { Download, KeyRound, MessageSquare } from 'lucide-react';
import { AgentFile } from '@/lib/lotSuperAgent';

function UploadGlyph() {
  return (
    <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" y1="3" x2="12" y2="15" />
    </svg>
  );
}

function ArchiveGlyph() {
  return (
    <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect width="20" height="5" x="2" y="3" rx="1" />
      <path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8" />
      <path d="M10 12h4" />
    </svg>
  );
}
import {
  importGitHubRepoToWorkspace,
  pushFileToGitHub,
  pushWorkspaceToGitHub,
} from '@/lib/githubConnector';
import { downloadWorkspaceAsZip } from '@/lib/zipExporter';

interface GitHubWorkspaceBarProps {
  files: Record<string, AgentFile>;
  activeFilePath: string;
  onRepoImported: (
    importedFiles: Record<string, AgentFile>,
    repoSummaryPrompt: string
  ) => void;
}

export function GitHubWorkspaceBar({
  files,
  activeFilePath,
  onRepoImported,
}: GitHubWorkspaceBarProps) {
  const [repoInput, setRepoInput] = useState('');
  const [connectedRepo, setConnectedRepo] = useState<{
    name: string;
    branch: string;
  } | null>(null);
  const [ghToken, setGhToken] = useState('');
  const [showTokenBox, setShowTokenBox] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [commitMessage, setCommitMessage] = useState('Update workspace via LOT Super-Agent');
  const [showCommitBox, setShowCommitBox] = useState(false);

  const fileCount = Object.keys(files || {}).length;

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!repoInput.trim() || loading) return;

    setLoading(true);
    setStatus('Fetching repo tree...');
    try {
      const {
        files: importedFiles,
        repoFullName,
        branch,
      } = await importGitHubRepoToWorkspace(repoInput, ghToken || undefined);

      const fileCount = Object.keys(importedFiles).length;
      setConnectedRepo({ name: repoFullName, branch });
      setStatus(`✓ Imported ${fileCount} files from ${repoFullName}`);

      onRepoImported(
        importedFiles,
        `I just imported the GitHub repository "${repoFullName}" (${fileCount} files) into the workspace. Analyze its architecture and tell me what improvements or bug fixes we can make.`
      );
    } catch (err: any) {
      setStatus(`⚠️ ${err?.message || 'Import failed'}`);
    } finally {
      setLoading(false);
    }
  };

  const handlePushActiveFile = async () => {
    if (!connectedRepo || !files[activeFilePath]) return;
    if (!ghToken) {
      setShowTokenBox(true);
      setStatus('Enter your GitHub Personal Access Token (repo scope) to push.');
      return;
    }

    setLoading(true);
    setStatus(`Pushing ${activeFilePath} to ${connectedRepo.name}...`);
    try {
      await pushFileToGitHub({
        repoFullName: connectedRepo.name,
        branch: connectedRepo.branch,
        filePath: activeFilePath,
        content: files[activeFilePath].content,
        commitMessage: `Update ${activeFilePath} via LOT Super-Agent`,
        githubToken: ghToken,
      });
      setStatus(`✓ Pushed ${activeFilePath} to ${connectedRepo.branch}!`);
    } catch (err: any) {
      setStatus(`⚠️ Push error: ${err?.message}`);
    } finally {
      setLoading(false);
    }
  };

  const handlePushWorkspace = async () => {
    if (!connectedRepo) {
      setStatus('⚠️ Connect or import a GitHub repository first to push changes.');
      return;
    }
    if (fileCount === 0) {
      setStatus('⚠️ No files in workspace to push.');
      return;
    }
    if (!ghToken) {
      setShowTokenBox(true);
      setStatus('Enter your GitHub Personal Access Token (repo scope) to push.');
      return;
    }

    setLoading(true);
    setStatus(`Pushing ${fileCount} files to ${connectedRepo.name}...`);
    try {
      const res = await pushWorkspaceToGitHub(
        connectedRepo.name,
        files,
        commitMessage,
        connectedRepo.branch,
        ghToken
      );
      if (res.success) {
        setStatus(`✓ Pushed ${res.filesCommitted ?? fileCount} files to ${connectedRepo.branch}!`);
        setShowCommitBox(false);
      } else {
        setStatus(`⚠️ Push error: ${res.error || 'Failed to push workspace'}`);
      }
    } catch (err: any) {
      setStatus(`⚠️ Push error: ${err?.message}`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="border-b border-zinc-800/80 bg-[#0c0c0f] px-3 py-2 text-xs text-zinc-200 space-y-2 shrink-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {/* GitHub Repo URL Input & Workspace File Count */}
        <div className="flex flex-1 items-center gap-2 min-w-[260px]">
          <form onSubmit={handleImport} className="flex flex-1 items-center gap-1.5">
            <input
              type="text"
              value={repoInput}
              onChange={(e) => setRepoInput(e.target.value)}
              placeholder="owner/repo or https://github.com/..."
              className="flex-1 min-w-[180px] rounded-md border border-zinc-800 bg-[#09090b] px-2.5 py-1 text-xs text-zinc-100 placeholder-zinc-500 outline-none focus:border-zinc-600"
            />
            <button
              type="submit"
              disabled={loading || !repoInput.trim()}
              className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-950 hover:bg-white disabled:opacity-40 transition"
            >
              <Download className="w-3 h-3" />
              <span>{loading ? 'Importing...' : 'Import'}</span>
            </button>
          </form>

          {fileCount > 0 && (
            <span
              className="hidden sm:inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-zinc-900 border border-zinc-800 text-zinc-400 font-mono text-[11px] shrink-0"
              title={`${fileCount} files in active workspace`}
            >
              <span className="w-1.5 h-1.5 rounded-full bg-zinc-300" />
              <span>{fileCount} file{fileCount !== 1 ? 's' : ''}</span>
            </span>
          )}
        </div>

        {/* Export ZIP & Push to GitHub Actions */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowTokenBox(!showTokenBox)}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition ${
              showTokenBox
                ? 'border-zinc-600 bg-zinc-800 text-zinc-100'
                : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200'
            }`}
            title="Configure GitHub Token for Private Repos & Direct Push"
          >
            <KeyRound className="w-3 h-3" />
            <span>Token</span>
          </button>

          {connectedRepo && (
            <>
              <button
                type="button"
                onClick={() => setShowCommitBox(!showCommitBox)}
                className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-300 hover:text-white transition"
                title="Edit Commit Message"
              >
                <MessageSquare className="w-3 h-3" />
                <span>Commit</span>
              </button>

              <button
                type="button"
                onClick={handlePushActiveFile}
                disabled={loading || !files[activeFilePath]}
                className="inline-flex items-center gap-1 rounded-md bg-zinc-900 border border-zinc-800 px-2 py-1 text-[11px] font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 transition"
                title={`Push only active file (${activeFilePath})`}
              >
                <UploadGlyph />
                <span>Push File</span>
              </button>

              <button
                type="button"
                onClick={handlePushWorkspace}
                disabled={loading || fileCount === 0}
                className="inline-flex items-center gap-1 rounded-md bg-zinc-100 px-2.5 py-1 text-[11px] font-medium text-zinc-950 hover:bg-white disabled:opacity-40 transition"
                title="Push all modified files in workspace in one batch commit"
              >
                <UploadGlyph />
                <span>Push All</span>
              </button>
            </>
          )}

          {fileCount > 0 && (
            <button
              type="button"
              onClick={() =>
                downloadWorkspaceAsZip(
                  files,
                  connectedRepo?.name.split('/')[1] || 'lot-workspace'
                )
              }
              className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:text-white hover:bg-zinc-800 transition"
            >
              <ArchiveGlyph />
              <span>Export ZIP</span>
            </button>
          )}
        </div>
      </div>

      {/* Optional Commit Message Input */}
      {showCommitBox && connectedRepo && (
        <div className="flex items-center gap-2 pt-1">
          <input
            type="text"
            value={commitMessage}
            onChange={(e) => setCommitMessage(e.target.value)}
            placeholder="Commit message (e.g. Update features via LOT Super-Agent)"
            className="flex-1 rounded-md border border-zinc-800 bg-[#09090b] px-2.5 py-1 text-xs text-zinc-200 outline-none focus:border-zinc-600"
          />
          <button
            type="button"
            onClick={handlePushWorkspace}
            disabled={loading}
            className="rounded-md bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-950 hover:bg-white transition"
          >
            Push Now
          </button>
        </div>
      )}

      {/* Optional GitHub Token Input for Private Repos / Pushing Commits */}
      {showTokenBox && (
        <div className="flex items-center gap-2 pt-1">
          <input
            type="password"
            value={ghToken}
            onChange={(e) => setGhToken(e.target.value)}
            placeholder="Paste GitHub Token (ghp_...) for private repos or pushing commits"
            className="flex-1 rounded-md border border-zinc-800 bg-[#09090b] px-2.5 py-1 text-xs text-zinc-200 outline-none focus:border-zinc-600"
          />
        </div>
      )}

      {/* Status Bar */}
      {status && (
        <div className="text-[11px] text-zinc-400 truncate font-mono">{status}</div>
      )}
    </div>
  );
}

export default GitHubWorkspaceBar;
