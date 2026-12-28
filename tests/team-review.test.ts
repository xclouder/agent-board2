import { expect, test } from "vitest";
import { type Team, type TeamMember, type ReviewVersion } from "@agentboard2/protocol";
import { assessReviewStep, verifyReviewVersion } from "../packages/daemon/src/team-review.js";

const team: Team = {
  id:"review", goal:"goal", projectId:"p", status:"running", members:[],
  workflow: {kind:"mr-review", threshold:"P1", trackMR:false, resume:true},
};
const reader: TeamMember = {providerId:"gemini", title:"review", write:false, instruction:"review", needs:[1],
  kind:"review", acceptance:"no blockers"};
const issue = { id:"R1", severity:"P1" as const, description:"Missing validation" };
const report = (values: object) => "[TEAM_RESULT] " + JSON.stringify({
  verdict:"pass", checks:[{pass:true, evidence:"inspection"}], commands:[], paths:[], findings:[issue], ...values,
});

test("threshold takes precedence over a free-form verdict without bypassing evidence and path checks",()=>{
  const assess = (values:object) => assessReviewStep(team,reader,report(values)).review;
  expect(assess({})?.verdict).toBe("needs_revision");
  expect(assess({findings:[{...issue,severity:"P0"}]})?.verdict).toBe("needs_revision");
  expect(assess({findings:[{...issue,severity:"P2"}]})?.verdict).toBe("pass");
  expect(assess({verdict:"reject",findings:[{...issue,severity:"P3"}]})?.verdict).toBe("reject");
  expect(assessReviewStep({...team,workflow:{...team.workflow!,threshold:"P0"}},reader,report({})).review?.verdict).toBe("pass");
  expect(assessReviewStep({...team,workflow:{...team.workflow!,threshold:"P3"}},reader,
    report({findings:[{...issue,severity:"P3"}]})).review?.verdict).toBe("needs_revision");
  for(const invalid of [{findings:[issue,issue]},{findings:["P0"]},{findings:[{...issue,severity:"P4"}]},
    {paths:["secret"]},{checks:[],findings:[]},{findings:[],verdict:"needs_revision"}])
    expect(()=>assess(invalid)).toThrow();
  expect(()=>assessReviewStep(team,reader,report({})+"\n"+report({}))).toThrow("唯一");
});

test("a finding cannot disappear, be duplicated or be marked open and resolved together",()=>{
  const previous: Team = {...team,reviewRounds:[{at:"",taskId:"t",findings:[issue],verdict:"needs_revision",resolved:[]}]};
  const assess = (data:object)=>assessReviewStep(previous,reader,report(data));
  expect(()=>assess({findings:[]})).toThrow("ID");
  expect(()=>assess({resolved:["R1"]})).toThrow("ID");
  expect(()=>assess({resolved:["R9"]})).toThrow("ID");
  expect(assess({resolved:["R1"],findings:[]}).review?.verdict).toBe("pass");
});

const version: ReviewVersion = {url:"https://host/gr/repo/-/merge_requests/6",branch:"feat/test",sha:"a".repeat(40)};
test("tracked reviews cannot switch MR, branch or commit, and repairs need a new commit",()=>{
  const tracked: Team = {...team,workflow:{...team.workflow!,trackMR:true},reviewVersion:version,
    reviewRounds:[{at:"",taskId:"t",findings:[issue],resolved:[],verdict:"needs_revision",version}]};
  for(const v of [undefined,{...version,url:version.url+"7"},{...version,branch:"main"},{...version,sha:"b".repeat(40)}])
    expect(()=>assessReviewStep(tracked,reader,report({version:v}))).toThrow();
  expect(()=>assessReviewStep(tracked,{...reader,write:true,kind:"implementation"},report({version,findings:[]}))).toThrow("新版本");
});

test.each([["-/merge_requests","merge-requests"],["pull","pull"]])("checks %s head and exact branch on origin", async (path,ref)=>{
  const v = {...version,url:"https://host/gr/repo/"+path+"/6"};
  const fixture = async (_cwd:string,args:string[])=>{
    if(args[0]==="remote")return "git@host:gr/repo.git\n";
    if(args[0]==="symbolic-ref")return "refs/heads/feat/test\n";
    if(args[0]==="rev-parse")return v.sha;
    if(args[0]==="ls-remote")return v.sha+"\trefs/heads/feat/test\n"+v.sha+"\trefs/"+ref+"/6/head\n";
    throw Error("unexpected command");
  };
  await verifyReviewVersion(".",v,fixture);
  for(const invalid of [{...v,branch:"main"},{...v,url:v.url+"2"},{...v,url:v.url.replace("host","other")},
    {...v,url:"file:///gr/repo/pull/6"},{...v,url:v.url+"?token=bad"}])
    await expect(verifyReviewVersion(".",invalid,fixture)).rejects.toThrow();
  await expect(verifyReviewVersion(".",v,async(cwd,args)=>args[0]==="ls-remote"?"":fixture(cwd,args))).rejects.toThrow("版本不一致");
});
