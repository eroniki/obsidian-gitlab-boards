import type { Board, Issue } from "../model";
import { countText } from "../views/board";
import type { CanvasBoard, CanvasCard } from "./boardCanvas";

/** One GitLab issue as a card of the shared board canvas. */
export function issueCard(issue: Issue, board: Board, note?: string): CanvasCard {
  // On a project board GitLab shows #12; issues from other projects (group boards) keep the full path.
  const own = board.parent.kind === "project" && issue.projectPath === board.parent.fullPath;
  return {
    id: issue.id,
    key: own ? `#${issue.iid}` : issue.reference,
    title: issue.title,
    url: issue.url || undefined,
    state: issue.state === "closed" ? "done" : "open",
    kind: issue.type ? issue.type[0].toUpperCase() + issue.type.slice(1) : undefined,
    labels: issue.labels.map((l) => ({ name: l.title, color: l.color })),
    assignees: issue.assignees.map((a) => `@${a}`),
    fields: [
      { name: "Milestone", value: issue.milestone ?? "" },
      { name: "Due", value: issue.dueDate ?? "" },
      { name: "Weight", value: issue.weight === undefined ? "" : String(issue.weight) },
      { name: "Confidential", value: issue.confidential ? "yes" : "" },
    ],
    note,
  };
}

/** A GitLab board as the shared board canvas: one column per list, the cards loaded so far. */
export function gitlabCanvas(board: Board, noteFor: (issue: Issue) => string | undefined = () => undefined): CanvasBoard {
  return {
    title: board.name,
    url: board.url || undefined,
    source: "GitLab",
    subtitle: board.parent.fullPath,
    lanes: [
      {
        id: "all",
        columns: board.lists.map((list) => {
          const count = countText(list, list.issues.length, false);
          return {
            id: list.id,
            title: list.title,
            color: list.color,
            count: count === String(list.issues.length) ? undefined : count,
            cards: list.issues.map((i) => issueCard(i, board, noteFor(i))),
            more: list.endCursor ? "More issues are on GitLab; Load more on the board adds them here." : undefined,
          };
        }),
      },
    ],
  };
}
