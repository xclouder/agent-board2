defmodule AgentBoard2Relay.Application do
  use Application

  @impl true
  def start(_type, _args) do
    config = AgentBoard2Relay.RuntimeConfig.boot()

    children = [
      {DNSCluster, query: config.cluster_query || :ignore},
      AgentBoard2Relay.StaticCluster,
      AgentBoard2Relay.Metrics,
      AgentBoard2Relay.Placement,
      AgentBoard2Relay.RuntimeSupervisor
    ]

    Supervisor.start_link(children, strategy: :one_for_one, name: AgentBoard2Relay.Supervisor)
  end
end
