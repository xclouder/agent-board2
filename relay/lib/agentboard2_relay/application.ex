defmodule AgentBoard2Relay.Application do
  use Application

  @impl true
  def start(_type, _args) do
    config = AgentBoard2Relay.RuntimeConfig.boot()

    creation_key_digest =
      config.groups_create_key && :crypto.hash(:sha256, config.groups_create_key)

    children = [
      {DNSCluster, query: config.cluster_query || :ignore},
      AgentBoard2Relay.StaticCluster,
      AgentBoard2Relay.Metrics,
      AgentBoard2Relay.Placement,
      {AgentBoard2Relay.GroupDirectory,
       path: config.groups_file, creation_key_digest: creation_key_digest},
      AgentBoard2Relay.RuntimeSupervisor
    ]

    Supervisor.start_link(children, strategy: :one_for_one, name: AgentBoard2Relay.Supervisor)
  end
end
