import { rpcPlugin } from "./plugin.js";
import { searchWorkspace, workspaceFileLinks } from "../workspace-search.js";

export default rpcPlugin("workspace", ["board", "searches"], ({ board, searches }) => {
  return {
    "chat.workspace.entries": (input) => board.listWorkspaceEntries(input),
    "chat.workspace.search": async ({ taskId, query, searchId }, _owner, peer) => {
      searches.get(peer)?.controller.abort(new Error("搜索已更新"));
      const controller = new AbortController();
      searches.set(peer, { id: searchId, controller });
      try {
        return await searchWorkspace(board.chatWorkspace(taskId), query, AbortSignal.any([peer, controller.signal]));
      } finally {
        if (searches.get(peer)?.controller === controller) searches.delete(peer);
      }
    },
    "chat.workspace.search.cancel": ({ searchId }, _owner, peer) => {
      const running = searches.get(peer);
      if (!running || running.id !== searchId) return false;
      running.controller.abort(new Error("搜索已取消"));
      return true;
    },
    "chat.workspace.fileLinks": ({ taskId, paths, fresh }, _owner, peer) =>
      workspaceFileLinks(board.chatWorkspace(taskId), paths, peer, fresh),
    "chat.workspace.open": (input) => board.openWorkspaceFile(input),
    "chat.workspace.download": (input) => board.downloadWorkspaceFile(input),
    "chat.workspace.save": (input) => board.saveWorkspaceFile(input),
    "chat.workspace.status": (input) => board.getWorkspaceStatus(input),
    "chat.workspace.gitActions": (input) => board.getWorkspaceGitActions(input),
    "chat.workspace.commit": (input) => board.commitWorkspace(input),
    "chat.workspace.push": (input) => board.pushWorkspace(input),
    "chat.workspace.history": (input) => board.getWorkspaceHistory(input),
    "chat.workspace.branchCompare": (input) => board.getWorkspaceBranchCompare(input),
    "chat.workspace.identity": (input) => board.getWorkspaceIdentity(input),
    "chat.workspace.branches": (input) => board.getWorkspaceBranches(input),
    "chat.workspace.pr.get": (input) => board.getWorkspacePr(input),
    "chat.workspace.pr.section": (input) => board.getWorkspacePrSection(input),
    "chat.workspace.pr.link": (input) => board.linkWorkspacePr(input),
    "chat.workspace.pr.discussion": (input) => board.updateWorkspacePrDiscussion(input),
    "chat.workspace.pr.ask": (input) => board.askWorkspacePrAgent(input),
    "chat.workspace.pr.fileViews": (input) => board.getWorkspacePrFileViews(input),
    "chat.workspace.pr.fileViewed": (input) => board.setWorkspacePrFileViewed(input),
    "chat.workspace.pr.fileContext": (input) => board.getWorkspacePrFileContext(input),
    "chat.workspace.pr.lineComment": (input) => board.addWorkspacePrLineComment(input),
    "chat.workspace.switchBranch": (input) => board.switchWorkspaceBranch(input),
    "chat.workspace.branchDiff": (input) => board.getWorkspaceBranchDiff(input),
    "chat.workspace.review.get": (input) => board.getWorkspaceReview(input),
    "chat.workspace.review.save": (input) => board.saveWorkspaceReview(input),
    "chat.workspace.review.remove": (input) => board.removeWorkspaceReview(input),
    "chat.workspace.review.send": (input) => board.sendWorkspaceReview(input),
    "chat.workspace.diff": (input) => board.getWorkspaceDiff(input),
    "chat.workspace.createEntry": (input) => board.createWorkspaceEntry(input),
    "chat.workspace.stage": (input) => board.stageWorkspaceChanges(input),
  };
});
