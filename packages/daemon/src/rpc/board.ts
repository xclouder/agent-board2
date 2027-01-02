import { rpcPlugin } from "./plugin.js";

export default rpcPlugin("board", ["board", "teams"], ({ board, teams }) => ({
  "board.get": () => board.snapshot(),
  "executeConfig.change": (input) => board.changeExecuteConfig(input),
  "integration.projects": () => board.integrationProjects(),
  "integration.configs": () => board.integrationConfigs(),
  "integration.create": (input, _owner, signal) => board.createIntegrationTask(input, signal),
  "integration.status": ({ taskId }) => board.integrationStatus(taskId),
  "project.setParent": (input) => board.setProjectParent(input.path),
  "project.create": (input) => board.createProject(input),
  "project.add": (input) => board.addProject(input),
  "project.remove": (input) => board.removeProject(input.projectId),
  "project.associate": (input) => board.associateProject(input),
  "project.dictation.terms": (input) => board.updateProjectDictationTerms(input),
  "project.files": (input) => board.files(input),
  "task.create": (input) => board.create(input),
  "task.update": (input) => board.updateTask(input),
  "task.setKey": (input) => board.setKeyTask(input),
  "task.delete": (input) => board.deleteTask(input.taskId),
  "task.get": (input) => board.getTask(input.taskId),
  "task.options": (input, _owner, signal) =>
    board.taskOptions(input, signal),
  "task.start": (input, _owner, signal) => board.start(input, signal),
  "task.message": (input) => board.send(input),
  "task.cancel": (input) => {
    const { taskId, expectedTurn } = input;
    return board.cancel(taskId, expectedTurn);
  },
  "task.finish": (input) => teams.finish(input),
  "task.permission": (input) => board.decide(input),
}));
