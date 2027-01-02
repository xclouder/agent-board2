import { rpcPlugin } from "./plugin.js";

export default rpcPlugin("teams", ["board", "teams"], ({ board, teams }) => ({
  "team.shared": () => board.library.shared(),
  "team.library": async ({ projectId }) => {
    await board.library.ensureSynced();
    return projectId ? { ...board.library.list(), projectRoles: teams.projectRoles(projectId) } : board.library.list();
  },
  "team.manage": (input) => board.library.manage(input),
  "team.previewRole": async (input) => { await board.library.ensureSynced(); return board.library.preview(input); },
  "team.roleTask": async (input) => { await board.library.ensureSynced(); return board.createRoleTask(input); },
  "team.list": () => teams.list(),
  "team.designer": () => teams.designer(),
  "team.configureDesigner": input => teams.configureDesigner(input),
  "team.plan": (input) => teams.plan(input),
  "team.start": async (input) => { await board.library.ensureSynced(); return teams.start(input); },
  "team.control": async (input) => {
    if (input.member?.roleId) await board.library.ensureSynced();
    return teams.control(input);
  },
}));
