> Joinlet · Fonte: `apps/web/DESIGN.md`. Projeção do arquivo do repositório. Alterações feitas aqui são preservadas para revisão; o arquivo original não é substituído.

# Joinlet interface

The editor uses React, TypeScript, React Flow and reusable application components. Diagram meaning and layout are stored separately. Documents use Markdown and sketches use Excalidraw.

Use the existing theme tokens, accessible contrast, keyboard interaction and focus patterns. Public naming is Joinlet; existing technical identifiers remain compatible. The Jo mascot and bundled brand assets follow `TRADEMARKS.md`; internal generation prompts are not delivery assets.

Keep descriptions faithful to implemented behavior. The application supports browser, folder, GitHub and hosted storage through adapters. Cloud account access is enforced by the server. Architecture editing does not automatically rewrite arbitrary source code.

Use the product architecture in `.arch/` and the existing tests when changing behavior. Record decisions in public product documentation without including private workspaces, personal machine paths, credentials or internal operational notes.

## Editor tabs and groups

The editor area follows the VS Code workbench layout: an editor surface, a continuous tab strip with an active tab connected to the content, quiet borders, and group actions at the right edge. Joinlet keeps its own name, icons and content. Light and high-contrast preferences remain supported.

Diagrams, Markdown documents, sketches and Overview can stay open in tabs. Groups split right or down, nest in either direction, resize by pointer or keyboard, and collapse when their last tab moves or closes. Tabs can be reordered, dragged between groups or dropped near an edge to create a split. Context menus provide close, close others, close to the right, pin, move and split actions. Bulk close preserves pinned tabs. Layout supports up to eight groups.

The focused group determines the workspace target for tools, comments, chat and collaboration. Inactive diagram groups use a scoped canvas store and retain their own camera; activating one passes through the existing workspace switch guards. Loaded document and sketch tabs remain mounted to retain their history and state; diagram cameras are cached separately for each tab and group. Diagram undo history is restored during the session only if the canonical model and positions still match; incoming changes invalidate stale history. Browser reload restores layout, not undo history.

Personal tab/group layout is saved in localStorage under the existing workspace identity. It never enters `.arch`, shared content or invitations. Restoration validates the saved tree, bounds its size and removes deleted or inaccessible items. Navigation errors keep the previous group active, and queued navigation is discarded if the workspace changes.

Shortcuts: Ctrl/Cmd+\ splits right; Shift+Ctrl/Cmd+\ splits down; Ctrl/Cmd+W closes the active tab; Shift+Ctrl/Cmd+T reopens a closed tab; Ctrl/Cmd+PageUp/PageDown switches tabs; Ctrl/Cmd+1…8 focuses a group. Sidebar toggling uses Ctrl/Cmd+B. Tab arrows, Home/End and Delete work within the tab strip. Browser/platform shortcuts may take precedence when the page does not receive the key.

A single click in the sidebar opens an italic preview tab that the next click reuses; editing the item, double-clicking it (in the sidebar or on the tab), moving or splitting it keeps the tab. The sidebar selects several items with Ctrl/Cmd+click, Shift+click and Shift+arrows, then moves, opens or deletes them together; F2 renames, right-click opens the row menu, and an item can be dragged onto an editor group or its edge. Folder branches draw indent guides. Tabs use only the existing theme tokens: a lighter strip with the active tab in the content colour curving into it, and a breadcrumb path below. On desktop the workspace actions sit at the right of the top strip (on phones they float above it); with the sidebar closed a narrow rail keeps its button; with no tabs open an empty screen lists the next actions.
