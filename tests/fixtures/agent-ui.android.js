import React, { useState } from "react";
import { registerRootComponent } from "expo";
import { View, Text, ScrollView } from "react-native";
import "../../packages/app/src/runtime";
import { AndroidChatPrompt } from "../../packages/app/src/AndroidChatPrompt";
import { AgentDashboard } from "../../packages/app/src/AgentDashboard";
import flowChart from "./flow-chart.json";
import { ReplyModePicker } from "../../packages/app/src/ReplyModePicker";

const options = ["PC", "Android"].map(id => ({ id, label: id }));
const request = { id: "test", title: "Platform", kind: "question", options, questions: [
  { id: "platform", title: "Platform", formTitle: "Build", options },
  { id: "branch", title: "Branch", formTitle: "Build", options: [], allowText: true },
  { id: "cache", title: "Use cache", formTitle: "Build", checkbox: true, options: ["是", "否"].map(id => ({ id, label: id })) },
] };

function TestApp() {
  const [answers, setAnswers] = useState();
  const [folded, toggle] = useState(false);
  const [mode, setMode] = useState("auto");
  return <View style={{ flex: 1, padding: 16, paddingTop: 60 }}>
    <View style={{ flexDirection: "row" }}>
      <ReplyModePicker phone disabled={false} select={setMode} option={{ id: "replyMode", label: "回复方式", current: mode,
        choices: [{ id: "plain", label: "普通回复" }, { id: "auto", label: "自动选择" }, { id: "interactive", label: "交互式 UI" }] }} />
    </View>
    <ScrollView style={{ flex: 1 }}>
    <AgentDashboard surface={{ title: "Build monitor", surfaceId: "build", components: [
      { component: "Progress", label: "Progress", percent: answers ? 100 : 20 },
      flowChart,
      { component: "SequenceDiagram", label: "消息发送流程", participants: ["手机端", "Relay", "主机"], messages: [
        { from: "手机端", to: "Relay", label: "发送消息" },
        { from: "Relay", to: "主机", label: "转发加密请求" },
        { from: "主机", to: "主机", label: "处理任务" },
        { from: "主机", to: "Relay", label: "返回回执", kind: "response" },
        { from: "Relay", to: "手机端", label: "确认送达", kind: "response" },
        { from: "主机", to: "手机端", label: "同步执行状态", kind: "response" },
        { from: "手机端", to: "Relay", label: "重新连接后请求同步离线期间的任务进度与历史记录" },
        { from: "Relay", to: "主机", label: "请求历史记录" },
        { from: "主机", to: "主机", label: "读取历史记录" },
        { from: "主机", to: "Relay", label: "返回历史记录", kind: "response" },
        { from: "Relay", to: "手机端", label: "同步完成", kind: "response" },
      ] },
      { component: "BarChart", label: "Frame time", unit: "ms", points: [{ label: "GPU", value: 12 }] },
      { component: "PieChart", label: "Modules", points: [{ label: "Core", value: 3 }, { label: "App", value: 2 }] },
      { component: "DonutChart", label: "Cache", points: [{ label: "Hits", value: 9 }, { label: "Misses", value: 1 }] },
      { component: "LineChart", label: "Delta", unit: "ms", points: [{ label: "Mon", value: -2 }, { label: "Tue", value: 4 }, { label: "Wed", value: 3 }] },
    ] }} />
    </ScrollView>
    {answers ? <Text>{JSON.stringify(answers)}</Text> :
      <AndroidChatPrompt request={request} folded={folded} toggle={() => toggle(!folded)} submitForm={setAnswers} />}
  </View>;
}
registerRootComponent(TestApp);
