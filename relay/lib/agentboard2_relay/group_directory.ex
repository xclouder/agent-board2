defmodule AgentBoard2Relay.GroupDirectory do
  @moduledoc false
  use GenServer
  require Logger

  @max_groups 128
  @max_members 128
  @max_invites 32
  @max_invite_ttl 7 * 24 * 60 * 60
  @presence_ttl 45
  @ticket_ttl 60
  @id_bytes 22
  @ticket_payload_bytes 8 + @id_bytes * 3
  @ticket_encoded_length div((@ticket_payload_bytes + 32) * 4 + 2, 3)

  def start_link(options) do
    case Keyword.get(options, :path) do
      nil ->
        :ignore

      path ->
        state = {path, Keyword.fetch!(options, :creation_key_digest)}
        GenServer.start_link(__MODULE__, state, name: Keyword.get(options, :name, __MODULE__))
    end
  end

  def request(params, directory \\ __MODULE__) do
    GenServer.call(directory, params, 3_000)
  catch
    :exit, _ -> {:error, 503, "Relay group directory is unavailable"}
  end

  @impl true
  def init({path, creation_key_digest}) do
    with :ok <- File.mkdir_p(Path.dirname(path)),
         {:ok, groups} <- load(path) do
      {:ok,
       %{
         path: path,
         groups: groups,
         presence: %{},
         ticket_key: :crypto.strong_rand_bytes(32),
         creation_key_digest: creation_key_digest
       }}
    else
      {:error, reason} -> {:stop, {:group_directory_storage, reason}}
    end
  end

  @impl true
  def format_status(status) do
    status
    |> Map.replace(:message, :redacted)
    |> Map.replace(:state, :redacted)
    |> Map.replace(:log, [])
  end

  @impl true
  def handle_call(params, _from, state) do
    case operate(params, state) do
      {:ok, result, %{groups: groups} = next} when groups == state.groups ->
        {:reply, {:ok, result}, next}

      {:ok, result, next} ->
        case save(state.path, next.groups) do
          :ok ->
            {:reply, {:ok, result}, next}

          {:error, reason} ->
            Logger.error("Relay group directory write failed: #{inspect(reason)}")
            {:reply, {:error, 503, "Relay group directory could not save changes"}, state}
        end

      {:error, _, _} = error ->
        {:reply, error, state}

      {:error, _, _, _} = error ->
        {:reply, error, state}
    end
  end

  defp operate(%{"op" => "create"} = params, state) do
    with {:ok, creator_token} <- creation_access(params, state.creation_key_digest),
         {:ok, name} <- name(params["name"]),
         {:ok, member_name} <- name(params["memberName"]),
         :ok <- capacity(state.groups, @max_groups, "Relay group limit reached") do
      group_id = random_id()
      {member, token} = new_member(member_name, "owner")
      group = %{"name" => name, "members" => %{member["id"] => member}, "invites" => %{}}

      result = membership(group_id, group, member, token)
      result = if creator_token, do: Map.put(result, :creatorToken, creator_token), else: result
      {:ok, result, put_in(state.groups[group_id], group)}
    end
  end

  defp operate(%{"op" => "join", "groupId" => group_id, "invite" => secret} = params, state) do
    with {:ok, member_name} <- name(params["memberName"]),
         %{} = group <- state.groups[group_id],
         invite when is_map(invite) <- by_secret(group["invites"], secret),
         :ok <- active_invite(invite),
         :ok <- expected_role(invite, params["expectedRole"]),
         :ok <- capacity(group["members"], @max_members, "Group member limit reached") do
      {member, token} = new_member(member_name, invite["role"])

      next =
        group
        |> put_in(["members", member["id"]], member)
        |> update_in(["invites"], &Map.delete(&1, invite["id"]))

      {:ok, membership(group_id, next, member, token), put_in(state.groups[group_id], next)}
    else
      nil -> {:error, 404, "Group invitation was not found"}
      {:error, _, _} = error -> error
    end
  end

  defp operate(%{"op" => op, "groupId" => group_id, "token" => token} = params, state) do
    with %{} = group <- state.groups[group_id],
         %{} = member <- by_secret(group["members"], token) do
      member_operation(op, params, group, member, state)
    else
      _ -> {:error, 401, "Group membership is invalid or has been revoked"}
    end
  end

  defp operate(_, _state), do: {:error, 400, "Invalid group request"}

  defp member_operation("list", %{"groupId" => group_id}, group, member, state) do
    presence = Map.get(state.presence, group_id, %{})
    members = group["members"] |> Map.values() |> Enum.map(&public_member(&1, presence))

    invites =
      if member["role"] == "owner" do
        group["invites"]
        |> Map.values()
        |> Enum.filter(&(active_invite(&1) == :ok))
        |> Enum.map(&public_invite/1)
      else
        []
      end

    {:ok, %{name: group["name"], members: members, invites: invites}, state}
  end

  defp member_operation("invite", %{"groupId" => group_id} = params, group, member, state) do
    with :ok <- owner(member),
         {:ok, {role, ttl}} <- invite_options(params) do
      invites = Map.filter(group["invites"], fn {_id, invite} -> active_invite(invite) == :ok end)

      with :ok <- capacity(invites, @max_invites, "Active invitation limit reached") do
        id = random_id()
        secret = random_secret()

        invite = %{
          "id" => id,
          "digest" => digest(secret),
          "role" => role,
          "expires" => System.system_time(:second) + ttl
        }

        next = put_in(state.groups[group_id]["invites"], Map.put(invites, id, invite))
        {:ok, %{invite: secret, inviteId: id, role: role, expiresAt: expires_at(invite)}, next}
      end
    end
  end

  defp member_operation("revokeInvite", params, group, member, state) do
    with :ok <- owner(member),
         true <- Map.has_key?(group["invites"], params["inviteId"]) do
      {_, next} = pop_in(state.groups[params["groupId"]]["invites"][params["inviteId"]])
      {:ok, %{}, next}
    else
      false -> {:error, 404, "Group invitation was not found"}
      {:error, _, _} = error -> error
    end
  end

  defp member_operation("removeMember", params, group, member, state) do
    with :ok <- owner(member),
         %{} = target <- group["members"][params["memberId"]],
         :ok <- removable(target) do
      {:ok, %{}, remove_member(state, params["groupId"], target)}
    else
      nil -> {:error, 404, "Group member was not found"}
      {:error, _, _} = error -> error
    end
  end

  defp member_operation("leave", %{"groupId" => group_id}, group, member, state) do
    case {member["role"], map_size(group["members"])} do
      {"owner", count} when count > 1 ->
        {:error, 409, "Other members remain in this group"}

      {"owner", _} ->
        {:ok, %{}, delete_group(state, group_id)}

      _ ->
        {:ok, %{}, remove_member(state, group_id, member)}
    end
  end

  defp member_operation("delete", %{"groupId" => group_id}, _group, member, state) do
    with :ok <- owner(member), do: {:ok, %{}, delete_group(state, group_id)}
  end

  defp member_operation("register", %{"groupId" => group_id} = params, group, member, state) do
    with true <- member["role"] in ["owner", "host"],
         {:ok, {server_id, public_key, online}} <- host_options(params),
         :ok <- host_binding(group, member, server_id, public_key) do
      host = %{"serverId" => server_id, "publicKey" => public_key}
      group_presence = Map.get(state.presence, group_id, %{})

      presence =
        if online do
          Map.put(group_presence, server_id, System.monotonic_time(:second) + @presence_ttl)
        else
          Map.delete(group_presence, server_id)
        end

      next =
        state
        |> put_in([:groups, group_id, "members", member["id"], "host"], host)
        |> put_in([:presence, group_id], presence)

      {:ok, %{}, next}
    else
      false -> {:error, 403, "This group member cannot register a host"}
      {:error, _, _} = error -> error
    end
  end

  defp member_operation("ticket", params, group, member, state) do
    case host_member(group["members"], params["serverId"]) do
      %{"id" => host_id} ->
        ticket = sign_ticket(state.ticket_key, params["groupId"], member["id"], host_id)
        {:ok, %{ticket: ticket}, state}

      nil ->
        {:error, 404, "Group host was not found"}
    end
  end

  defp member_operation("authorize", params, group, member, state) do
    with :ok <- receiving_host(member, params["serverId"]),
         {:ok, viewer_id} <- verify_ticket(state.ticket_key, params, member["id"]),
         :ok <- current_member(group, viewer_id) do
      {:ok, %{memberId: viewer_id}, state}
    end
  end

  defp member_operation("session", params, group, member, state) do
    with :ok <- receiving_host(member, params["serverId"]),
         :ok <- current_member(group, params["memberId"]) do
      {:ok, %{}, state}
    end
  end

  defp member_operation(_, _params, _group, _member, _state),
    do: {:error, 400, "Unknown group operation"}

  defp creation_access(%{"creationKey" => key} = params, digest)
       when is_binary(key) and byte_size(key) in 16..256 and is_binary(digest) do
    if :crypto.hash_equals(:crypto.hash(:sha256, key), digest),
      do: {:ok, creator_token(params["creatorId"], digest)},
      else: creation_forbidden()
  end

  defp creation_access(%{"creatorId" => id, "creatorToken" => token}, digest)
       when is_binary(token) and byte_size(token) == 43 do
    case creator_token(id, digest) do
      nil ->
        creation_forbidden()

      expected ->
        if :crypto.hash_equals(expected, token), do: {:ok, nil}, else: creation_forbidden()
    end
  end

  defp creation_access(_params, _digest), do: creation_forbidden()

  # Derive a separate authorization for each daemon. Changing the operator key
  # invalidates these authorizations without changing member credentials.
  defp creator_token(id, digest) when is_binary(id) and byte_size(id) in 1..128 do
    :crypto.mac(:hmac, :sha256, digest, "group-creator-v1:" <> id)
    |> Base.url_encode64(padding: false)
  end

  defp creator_token(_id, _digest), do: nil

  defp creation_forbidden do
    {:error, 403, "A valid Relay group creation key is required", "group_creation_unauthorized"}
  end

  defp host_options(%{"serverId" => server_id, "publicKey" => key, "online" => online})
       when is_binary(server_id) and byte_size(server_id) in 1..128 and
              is_binary(key) and byte_size(key) == 44 and is_boolean(online) do
    case Base.decode64(key) do
      {:ok, <<_::256>> = bytes} ->
        if Base.encode64(bytes) == key, do: {:ok, {server_id, key, online}}, else: invalid_host()

      _ ->
        invalid_host()
    end
  end

  defp host_options(_), do: invalid_host()
  defp invalid_host, do: {:error, 400, "Invalid group host registration"}

  defp host_binding(group, member, server_id, public_key) do
    case {member["host"], host_member(group["members"], server_id)} do
      {nil, nil} -> :ok
      {%{"serverId" => ^server_id, "publicKey" => ^public_key}, _} -> :ok
      _ -> {:error, 409, "Group host identity is already bound"}
    end
  end

  defp host_member(_members, server_id) when not is_binary(server_id), do: nil

  defp host_member(members, server_id) do
    Enum.find_value(members, fn {_id, member} ->
      if get_in(member, ["host", "serverId"]) == server_id, do: member
    end)
  end

  defp receiving_host(%{"host" => %{"serverId" => server_id}}, server_id), do: :ok
  defp receiving_host(_member, _id), do: {:error, 403, "Group host authorization is required"}

  defp current_member(group, viewer_id) do
    if Map.has_key?(group["members"], viewer_id),
      do: :ok,
      else: {:error, 401, "Group membership is invalid or has been revoked"}
  end

  defp sign_ticket(key, group, viewer, host) do
    expires = System.monotonic_time(:second) + @ticket_ttl
    payload = <<expires::signed-64, group::binary, viewer::binary, host::binary>>
    Base.url_encode64(payload <> sign(key, payload), padding: false)
  end

  defp verify_ticket(key, %{"ticket" => ticket, "groupId" => group}, host)
       when is_binary(ticket) and byte_size(ticket) == @ticket_encoded_length do
    with {:ok, <<payload::binary-size(@ticket_payload_bytes), signature::binary-size(32)>>} <-
           Base.url_decode64(ticket, padding: false),
         true <- :crypto.hash_equals(sign(key, payload), signature),
         <<expires::signed-64, ^group::binary-size(@id_bytes), viewer::binary-size(@id_bytes),
           ^host::binary-size(@id_bytes)>> <- payload,
         true <- expires > System.monotonic_time(:second) do
      {:ok, viewer}
    else
      _ -> invalid_ticket()
    end
  end

  defp verify_ticket(_key, _params, _host), do: invalid_ticket()
  defp invalid_ticket, do: {:error, 401, "Group connection ticket is invalid or expired"}
  defp sign(key, payload), do: :crypto.mac(:hmac, :sha256, key, payload)

  defp public_member(member, presence) do
    result = %{memberId: member["id"], name: member["name"], role: member["role"]}

    case member["host"] do
      %{"serverId" => id} = host ->
        now = System.monotonic_time(:second)
        Map.put(result, :host, Map.put(host, "online", Map.get(presence, id, now) > now))

      nil ->
        result
    end
  end

  defp public_invite(invite),
    do: %{inviteId: invite["id"], role: invite["role"], expiresAt: expires_at(invite)}

  defp expires_at(invite), do: invite["expires"] |> DateTime.from_unix!() |> DateTime.to_iso8601()

  defp new_member(name, role) do
    token = random_secret()
    {%{"id" => random_id(), "name" => name, "role" => role, "digest" => digest(token)}, token}
  end

  defp membership(group_id, group, member, token),
    do: %{
      groupId: group_id,
      name: group["name"],
      memberId: member["id"],
      role: member["role"],
      token: token
    }

  defp by_secret(records, secret) when is_binary(secret) and byte_size(secret) == 43 do
    hash = digest(secret)

    Enum.find_value(records, fn {_id, record} ->
      if :crypto.hash_equals(hash, record["digest"]), do: record
    end)
  end

  defp by_secret(_records, _secret), do: nil
  defp digest(secret), do: :crypto.hash(:sha256, secret) |> Base.url_encode64(padding: false)
  defp random_id, do: random_string(16)
  defp random_secret, do: random_string(32)

  defp random_string(bytes),
    do: bytes |> :crypto.strong_rand_bytes() |> Base.url_encode64(padding: false)

  defp remove_member(state, group_id, member) do
    {_, next} = pop_in(state.groups[group_id]["members"][member["id"]])

    case member["host"] do
      %{"serverId" => server_id} ->
        update_in(next.presence[group_id], &Map.delete(&1 || %{}, server_id))

      nil ->
        next
    end
  end

  defp delete_group(state, group_id),
    do: %{
      state
      | groups: Map.delete(state.groups, group_id),
        presence: Map.delete(state.presence, group_id)
    }

  defp owner(%{"role" => "owner"}), do: :ok
  defp owner(_), do: {:error, 403, "Group owner permission is required"}

  defp removable(%{"role" => "owner"}), do: {:error, 409, "The group owner cannot be removed"}
  defp removable(_), do: :ok

  defp invite_options(%{"role" => role, "ttlSeconds" => ttl})
       when role in ["host", "viewer"] and is_integer(ttl) and ttl in 1..@max_invite_ttl,
       do: {:ok, {role, ttl}}

  defp invite_options(_), do: {:error, 400, "Invalid group invitation role or lifetime"}

  defp expected_role(_, nil), do: :ok
  defp expected_role(%{"role" => role}, role), do: :ok
  defp expected_role(_, _), do: {:error, 409, "Group invitation has a different role"}

  defp active_invite(%{"expires" => expires}) do
    if expires > System.system_time(:second),
      do: :ok,
      else: {:error, 410, "Group invitation has expired"}
  end

  defp capacity(items, limit, _) when map_size(items) < limit, do: :ok
  defp capacity(_, _, message), do: {:error, 409, message}

  defp name(value) when is_binary(value) and byte_size(value) <= 480 do
    trimmed = String.trim(value)

    case :unicode.characters_to_binary(trimmed, :utf8, :utf16) do
      bytes when is_binary(bytes) and byte_size(bytes) in 1..240 -> {:ok, trimmed}
      _ -> invalid_name()
    end
  end

  defp name(_), do: invalid_name()
  defp invalid_name, do: {:error, 400, "A group or member name is missing or too long"}

  defp load(path) do
    case File.read(path) do
      {:ok, data} ->
        case Jason.decode(data) do
          {:ok, %{"version" => 1, "groups" => groups}} when is_map(groups) -> {:ok, groups}
          _ -> {:error, :invalid_groups_file}
        end

      {:error, :enoent} ->
        {:ok, %{}}

      {:error, reason} ->
        {:error, reason}
    end
  end

  defp save(path, groups) do
    temp = path <> "." <> random_id() <> ".tmp"

    with {:ok, file} <- :file.open(temp, [:write, :raw, :binary, :exclusive]) do
      try do
        with :ok <- File.chmod(temp, 0o600),
             :ok <- :file.write(file, Jason.encode_to_iodata!(%{version: 1, groups: groups})),
             :ok <- :file.sync(file),
             :ok <- :file.close(file) do
          File.rename(temp, path)
        end
      after
        :file.close(file)
        File.rm(temp)
      end
    end
  end
end
