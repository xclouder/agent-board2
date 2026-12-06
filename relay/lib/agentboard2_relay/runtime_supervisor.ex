defmodule AgentBoard2Relay.RuntimeSupervisor do
  @moduledoc false

  use Supervisor

  def start_link(_options), do: Supervisor.start_link(__MODULE__, :ok, name: __MODULE__)

  @impl true
  def init(:ok) do
    children = [
      AgentBoard2Relay.Capacity,
      {AgentBoard2Relay.Listener, ref: AgentBoard2Relay.Listener}
    ]

    Supervisor.init(children, strategy: :rest_for_one)
  end
end
