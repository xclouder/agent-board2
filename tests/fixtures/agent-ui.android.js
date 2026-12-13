import React, { useState } from "react";
import { registerRootComponent } from "expo";
import { View, Text } from "react-native";
import "../../packages/app/src/runtime";
import { AndroidChatPrompt } from "../../packages/app/src/AndroidChatPrompt";
import { AgentDashboard } from "../../packages/app/src/AgentDashboard";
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
    <AgentDashboard surface={{ title: "Build monitor", surfaceId: "build", components: [
      { component: "Progress", label: "Progress", percent: answers ? 100 : 20 },
      { component: "BarChart", label: "Frame time", unit: "ms", points: [{ label: "GPU", value: 12 }] },
    ] }} />
    {answers ? <Text>{JSON.stringify(answers)}</Text> :
      <AndroidChatPrompt request={request} folded={folded} toggle={() => toggle(!folded)} submitForm={setAnswers} />}
  </View>;
}
registerRootComponent(TestApp);
