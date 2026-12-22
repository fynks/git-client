// UI render smoke test: exercises the component tree through
// react-dom/server so a bad icon mapping, a broken prop contract or a
// top-level crash in a component fails CI instead of the browser.
import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { App } from "../ui/App";
import { Toolbar } from "../ui/components/Toolbar";
import { ChangesPanel } from "../ui/components/ChangesPanel";
import { DiffViewer } from "../ui/components/DiffViewer";
import { CommitArea } from "../ui/components/CommitArea";
import { Welcome } from "../ui/components/Welcome";
import { Toast } from "../ui/components/Toast";
import { Modal } from "../ui/components/Modal";
import { CloneModal } from "../ui/components/CloneModal";
import { FolderBrowser } from "../ui/components/FolderBrowser";
import * as Icons from "../ui/components/Icons";
import type { FileChange, RepoStatus } from "../shared/types";

function html(node: ReactNode): string {
  return renderToStaticMarkup(node);
}

const files: FileChange[] = [
  {
    id: "1",
    path: "src/app.ts",
    kind: "modified",
    section: "unstaged",
  },
  {
    id: "2",
    path: "docs/readme.md",
    kind: "added",
    section: "staged",
  },
  {
    id: "3",
    path: "src/renamed.ts",
    oldPath: "src/old.ts",
    kind: "renamed",
    section: "staged",
  },
];

const branch = { head: "main", unborn: false, detached: false };

describe("icon set", () => {
  test("every exported icon renders an svg", () => {
    for (const [name, Icon] of Object.entries(Icons)) {
      const markup = html(<Icon />);
      expect(markup.startsWith("<svg"), `${name} should render an svg`).toBe(
        true,
      );
      // Lucide icons carry their kebab-case name; the brand mark does not.
      if (name !== "LogoIcon") {
        expect(markup, `${name} should come from Lucide`).toContain("lucide-");
      }
    }
  });

  test("icons honour an explicit size", () => {
    const markup = html(<Icons.BranchIcon width={13} height={13} />);
    expect(markup).toContain('width="13"');
    expect(markup).toContain('height="13"');
  });
});

describe("components", () => {
  test("App renders the boot state without a status", () => {
    expect(html(<App />)).toContain("boot-splash");
  });

  test("Toolbar renders its actions", () => {
    const markup = html(
      <Toolbar
        repoName="git-client"
        branch={branch}
        push={{ allowed: true }}
        pull={{ allowed: false, reason: "dirty" }}
        busy={false}
        canFetch={true}
        onRefresh={() => {}}
        onFetch={() => {}}
        onPull={() => {}}
        onPush={() => {}}
        onOpen={() => {}}
        onClone={() => {}}
        // A backend without a dashboard (the Bun one) shows no Server button.
        serverAvailable={false}
        onServer={() => {}}
      />,
    );
    expect(markup).toContain("git-client");
    expect(markup).toContain("main");
    expect(markup).toContain("Refresh");
  });

  test("ChangesPanel renders both sections and every row", () => {
    const markup = html(
      <ChangesPanel
        files={files}
        selectedId="1"
        busy={false}
        onSelect={() => {}}
        onToggle={() => {}}
      />,
    );
    expect(markup).toContain("Staged Changes");
    expect(markup).toContain("Changes");
    expect(markup).toContain("app.ts");
    expect(markup).toContain("readme.md");
    expect(markup).toContain("renamed from src/old.ts");
    expect(markup).toContain('class="chevron open"');
  });

  test("DiffViewer renders a diff with its header controls", () => {
    const markup = html(
      <DiffViewer
        selected={files[0]!}
        loading={false}
        fileCount={1}
        onCopyPath={() => {}}
        diff={{
          path: "src/app.ts",
          staged: false,
          kind: "modified",
          isBinary: false,
          truncated: false,
          tooLarge: false,
          added: 2,
          removed: 1,
          diff: "@@ -1,2 +1,3 @@\n context\n+added\n-removed",
        }}
      />,
    );
    expect(markup).toContain("diff-copy");
    expect(markup).toContain("+2");
    expect(markup).toContain("diff-row add");
  });

  test("DiffViewer explains an empty diff", () => {
    const markup = html(
      <DiffViewer
        selected={files[0]!}
        loading={false}
        fileCount={1}
        diff={{
          path: "src/app.ts",
          staged: false,
          kind: "modified",
          isBinary: false,
          truncated: false,
          tooLarge: false,
          added: 0,
          removed: 0,
          diff: "",
        }}
      />,
    );
    expect(markup).toContain("No textual changes to display.");
  });

  test("CommitArea shows the staged count and branch", () => {
    const markup = html(
      <CommitArea
        stagedCount={2}
        branch={branch}
        busy={false}
        onCommit={() => {}}
      />,
    );
    expect(markup).toContain("2");
    expect(markup).toContain("Committing to main");
  });

  test("Welcome renders its actions", () => {
    const markup = html(<Welcome onOpen={() => {}} onClone={() => {}} />);
    expect(markup).toContain("Open Repository");
    expect(markup).toContain("Clone Repository");
  });

  test("Toast renders a message", () => {
    const markup = html(
      <Toast
        toast={{ kind: "success", message: "Committed.", id: 1 }}
        onDismiss={() => {}}
      />,
    );
    expect(markup).toContain("Committed.");
  });

  test("Modal renders as a labelled dialog", () => {
    const markup = html(
      <Modal title="Choose a folder" onClose={() => {}}>
        <p>body</p>
      </Modal>,
    );
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain("Choose a folder");
    expect(markup).toContain("body");
  });

  test("CloneModal and FolderBrowser render", () => {
    expect(
      html(
        <CloneModal
          initialParent="/tmp"
          onClone={() => {}}
          onClose={() => {}}
        />,
      ),
    ).toContain("Clone repository");
    expect(
      html(
        <FolderBrowser
          initialPath="/tmp"
          onSelect={() => {}}
          onClose={() => {}}
        />,
      ),
    ).toContain("Choose a folder");
  });
});

describe("status rendering", () => {
  const status: RepoStatus = {
    open: true,
    repoPath: "/home/user/git-client",
    isGitRepo: true,
    gitAvailable: true,
    branch,
    files,
    stagedCount: 2,
    unstagedCount: 1,
    remotes: ["origin"],
    defaultRemote: "origin",
    push: { allowed: false, reason: "wrong branch" },
    pull: { allowed: true },
  };

  test("an open repository shows the workspace", () => {
    const panel = html(
      <ChangesPanel
        files={status.files}
        selectedId={null}
        busy={false}
        onSelect={() => {}}
        onToggle={() => {}}
      />,
    );
    expect(panel).toContain("changes-panel");
    expect(status.stagedCount).toBe(2);
  });
});
