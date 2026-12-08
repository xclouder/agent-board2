defmodule AgentBoard2Relay.GroupHandler do
  @moduledoc false
  @behaviour :cowboy_handler

  alias AgentBoard2Relay.GroupDirectory

  @max_body 8_192
  @headers %{
    "access-control-allow-origin" => "*",
    "access-control-allow-methods" => "POST, OPTIONS",
    "access-control-allow-headers" => "content-type",
    "allow" => "POST, OPTIONS",
    "cache-control" => "no-store"
  }

  @impl true
  def init(request, _options) do
    response =
      case :cowboy_req.method(request) do
        "OPTIONS" -> :cowboy_req.reply(204, @headers, request)
        "POST" -> post(request)
        _ -> reply(request, {:error, 405, "Use POST for Relay group operations"})
      end

    {:ok, response, nil}
  end

  defp post(request) do
    case :cowboy_req.body_length(request) do
      length when is_integer(length) and length > @max_body ->
        reply(request, {:error, 413, "Group request is too large"})

      _ ->
        case :cowboy_req.read_body(request, %{length: @max_body + 1, period: 5_000}) do
          {:ok, body, request} when byte_size(body) <= @max_body ->
            result =
              case Jason.decode(body) do
                {:ok, %{} = params} -> GroupDirectory.request(params)
                _ -> {:error, 400, "Invalid group request JSON"}
              end

            reply(request, result)

          {_, _, request} ->
            reply(request, {:error, 413, "Group request is too large or incomplete"})
        end
    end
  end

  defp reply(request, {:ok, result}), do: json(request, 200, result)
  defp reply(request, {:error, status, message}), do: json(request, status, %{error: message})

  defp reply(request, {:error, status, message, code}),
    do: json(request, status, %{error: message, code: code})

  defp json(request, status, data) do
    :cowboy_req.reply(
      status,
      Map.put(@headers, "content-type", "application/json"),
      Jason.encode_to_iodata!(data),
      request
    )
  end
end
