import Config

if config_env() == :prod do
  {:ok, operations} = AgentBoard2Relay.Config.load()

  config :agentboard2_relay,
    runtime: operations
end
