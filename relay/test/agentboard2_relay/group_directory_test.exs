defmodule AgentBoard2Relay.GroupDirectoryTest do
  use ExUnit.Case, async: false

  alias AgentBoard2Relay.{GroupDirectory, Listener}

  @key Base.encode64(:binary.copy(<<1>>, 32))
  @other_key Base.encode64(:binary.copy(<<2>>, 32))
  @creation_key "test-operator-key"
  @creation_key_digest :crypto.hash(:sha256, @creation_key)

  setup context do
    file = Path.join(context.tmp_dir, "groups.json")

    directory =
      start_supervised!({GroupDirectory, path: file, creation_key_digest: @creation_key_digest})

    %{directory: directory, groups_file: file}
  end

  @tag :tmp_dir
  test "a PC can keep creating groups until the operator key changes", %{
    directory: directory,
    groups_file: file
  } do
    params = %{
      "op" => "create",
      "name" => "Studio",
      "memberName" => "PC",
      "creatorId" => "desktop-a"
    }

    assert {:error, 403, _, "group_creation_unauthorized"} =
             GroupDirectory.request(params, directory)

    assert {:ok, %{creatorToken: creator_token} = owner} =
             GroupDirectory.request(Map.put(params, "creationKey", @creation_key), directory)

    assert {:error, 403, _, "group_creation_unauthorized"} =
             GroupDirectory.request(Map.put(params, "creatorToken", owner.token), directory)

    saved = Map.put(params, "creatorToken", creator_token)

    assert {:error, 403, _, "group_creation_unauthorized"} =
             GroupDirectory.request(Map.put(saved, "creatorId", "desktop-b"), directory)

    assert {:ok, %{}} = request(directory, owner, "delete")
    assert {:ok, next_group} = GroupDirectory.request(saved, directory)
    refute next_group.groupId == owner.groupId
    refute File.read!(file) =~ creator_token

    stop_supervised!(GroupDirectory)

    restarted =
      start_supervised!({GroupDirectory, path: file, creation_key_digest: @creation_key_digest})

    assert {:ok, _} = GroupDirectory.request(saved, restarted)
    stop_supervised!(GroupDirectory)

    rotated =
      start_supervised!(
        {GroupDirectory,
         path: file, creation_key_digest: :crypto.hash(:sha256, "new-operator-key")}
      )

    assert {:error, 403, _, "group_creation_unauthorized"} =
             GroupDirectory.request(saved, rotated)

    assert {:ok, %{name: "Studio"}} = request(rotated, next_group, "list")
  end

  @tag :tmp_dir
  test "an invitation gives access to the changing host roster and scoped tickets", %{
    directory: directory
  } do
    owner = create(directory)
    assert {:ok, %{}} = register(directory, owner, "alpha", @key)
    assert {:error, 409, _} = register(directory, owner, "other-alpha", @key)

    host_invite = invite(directory, owner, "host")
    assert host_invite.role == "host"
    assert {:error, 409, _} = join(directory, owner, host_invite, "Laptop", "viewer")
    host = join_member(directory, owner, host_invite, "Laptop", "host")

    assert {:error, 409, _} = register(directory, host, "alpha", @other_key)
    assert {:ok, %{}} = register(directory, host, "beta", @other_key)
    assert {:error, 409, _} = register(directory, host, "beta", @key)
    assert {:error, 409, _} = register(directory, host, "gamma", @other_key)

    viewer_invite = invite(directory, owner, "viewer")
    viewer = join_member(directory, owner, viewer_invite, "Phone", "viewer")
    assert {:error, 404, _} = join(directory, owner, viewer_invite, "Another phone", "viewer")
    assert {:error, 403, _} = register(directory, viewer, "gamma", @key)

    assert {:ok, %{name: "Studio", members: members, invites: []}} =
             request(directory, viewer, "list")

    hosts = members |> Enum.flat_map(&List.wrap(&1[:host])) |> Enum.sort_by(& &1["serverId"])

    assert hosts == [
             %{"serverId" => "alpha", "publicKey" => @key, "online" => true},
             %{"serverId" => "beta", "publicKey" => @other_key, "online" => true}
           ]

    assert Enum.all?(members, &(Map.keys(&1) -- [:memberId, :name, :role, :host] == []))

    assert {:error, 403, _} =
             request(directory, viewer, "invite", %{role: "viewer", ttlSeconds: 30})

    assert {:ok, %{ticket: ticket}} = request(directory, viewer, "ticket", %{serverId: "beta"})
    assert {:error, 401, _} = authorize(directory, owner, "alpha", ticket)
    assert {:error, 403, _} = authorize(directory, viewer, "beta", ticket)

    other_owner = create(directory)
    assert {:ok, %{}} = register(directory, other_owner, "beta", @other_key)
    assert {:error, 401, _} = authorize(directory, other_owner, "beta", ticket)

    <<first, rest::binary>> = ticket
    tampered = <<Bitwise.bxor(first, 1), rest::binary>>
    assert {:error, 401, _} = authorize(directory, host, "beta", tampered)

    assert {:ok, %{memberId: member_id}} = authorize(directory, host, "beta", ticket)
    assert member_id == viewer.memberId

    assert {:ok, %{}} =
             request(directory, host, "session", %{serverId: "beta", memberId: member_id})

    assert {:ok, %{}} = request(directory, owner, "removeMember", %{memberId: member_id})

    assert {:error, 401, _} = request(directory, viewer, "list")
    assert {:error, 404, _} = join(directory, owner, viewer_invite, "Phone", "viewer")
    assert {:error, 401, _} = authorize(directory, host, "beta", ticket)

    assert {:error, 401, _} =
             request(directory, host, "session", %{serverId: "beta", memberId: member_id})

    assert {:ok, %{}} = register(directory, host, "beta", @other_key, false)
    assert {:ok, %{members: members}} = request(directory, owner, "list")
    assert Enum.find(members, &(&1.memberId == host.memberId)).host["online"] == false
  end

  @tag :tmp_dir
  test "expired and revoked invitations cannot be redeemed and deletion revokes all members", %{
    directory: directory
  } do
    owner = create(directory)
    expiring = invite(directory, owner, "viewer", 1)
    revoked = invite(directory, owner, "viewer")
    assert {:ok, %{}} = request(directory, owner, "revokeInvite", %{inviteId: revoked.inviteId})
    assert {:error, 404, _} = join(directory, owner, revoked, "Phone", "viewer")

    used = invite(directory, owner, "viewer")
    viewer = join_member(directory, owner, used, "Phone", "viewer")
    remaining = invite(directory, owner, "viewer")
    assert {:error, 409, _} = request(directory, owner, "leave")

    assert {:error, 409, _} =
             request(directory, owner, "removeMember", %{memberId: owner.memberId})

    Process.sleep(1_025)
    assert {:error, 410, _} = join(directory, owner, expiring, "Tablet", "viewer")

    assert {:ok, %{invites: [listed]}} = request(directory, owner, "list")
    assert listed.inviteId == remaining.inviteId
    refute Map.has_key?(listed, :invite)

    assert {:ok, %{}} = request(directory, owner, "delete")
    assert {:error, 401, _} = request(directory, owner, "list")
    assert {:error, 401, _} = request(directory, viewer, "list")
  end

  @tag :tmp_dir
  test "members and host bindings survive restart while presence and tickets are ephemeral", %{
    groups_file: file
  } do
    owner = create(GroupDirectory)
    assert {:ok, %{}} = register(GroupDirectory, owner, "alpha", @key)
    invitation = invite(GroupDirectory, owner, "viewer")
    viewer = join_member(GroupDirectory, owner, invitation, "Phone", "viewer")

    assert {:ok, %{ticket: ticket}} =
             request(GroupDirectory, viewer, "ticket", %{serverId: "alpha"})

    persisted = File.read!(file)

    for secret <- [owner.token, viewer.token, invitation.invite, ticket],
        do: refute(persisted =~ secret)

    stop_supervised!(GroupDirectory)

    directory =
      start_supervised!({GroupDirectory, path: file, creation_key_digest: @creation_key_digest})

    assert {:ok, %{members: members}} = request(directory, viewer, "list")
    assert Enum.find(members, &(&1.memberId == owner.memberId)).host["online"] == false
    assert {:error, 404, _} = join(directory, owner, invitation, "Tablet", "viewer")
    assert {:error, 401, _} = authorize(directory, owner, "alpha", ticket)
    assert {:ok, %{}} = register(directory, owner, "alpha", @key)
    assert {:error, 409, _} = register(directory, owner, "alpha", @other_key)

    :sys.replace_state(directory, fn state ->
      put_in(state.presence[owner.groupId]["alpha"], System.monotonic_time(:second) - 1)
    end)

    assert {:ok, %{members: members}} = request(directory, viewer, "list")
    assert Enum.find(members, &(&1.memberId == owner.memberId)).host["online"] == false
  end

  @tag :tmp_dir
  test "the public route supports preflight and bounds input" do
    assert {204, headers, ""} = http("OPTIONS")
    assert headers =~ "access-control-allow-origin: *"
    assert headers =~ "cache-control: no-store"
    assert {405, _, %{"error" => _}} = http("GET")
    assert {413, _, %{"error" => _}} = http("POST", String.duplicate(" ", 8_193))
    assert {400, _, %{"error" => _}} = http("POST", "{")

    create = %{op: "create", name: "Studio", memberName: "Desktop"}
    assert {403, _, %{"error" => _}} = http("POST", Jason.encode!(create))

    assert {403, _, %{"error" => error}} =
             http("POST", Jason.encode!(Map.put(create, :creationKey, "incorrect-operator-key")))

    refute error =~ "incorrect-operator-key"

    assert {200, _, %{"role" => "owner", "groupId" => id, "token" => token}} =
             http("POST", Jason.encode!(Map.put(create, :creationKey, @creation_key)))

    assert {200, _, %{"members" => [%{"name" => "Desktop"}]}} =
             http("POST", Jason.encode!(%{op: "list", groupId: id, token: token}))

    stop_supervised!(GroupDirectory)

    assert {503, _, %{"error" => _}} =
             http("POST", Jason.encode!(%{op: "list", groupId: id, token: token}))
  end

  defp create(directory) do
    assert {:ok, owner} =
             call(directory, %{
               op: "create",
               name: "Studio",
               memberName: "Desktop",
               creationKey: @creation_key
             })

    owner
  end

  defp invite(directory, owner, role, ttl \\ 60) do
    assert {:ok, invite} = request(directory, owner, "invite", %{role: role, ttlSeconds: ttl})
    invite
  end

  defp join_member(directory, owner, invite, name, expected_role) do
    assert {:ok, member} = join(directory, owner, invite, name, expected_role)
    member
  end

  defp join(directory, owner, invite, name, expected_role) do
    call(directory, %{
      op: "join",
      groupId: owner.groupId,
      invite: invite.invite,
      memberName: name,
      expectedRole: expected_role
    })
  end

  defp register(directory, member, server_id, key, online \\ true),
    do:
      request(directory, member, "register", %{
        serverId: server_id,
        publicKey: key,
        online: online
      })

  defp authorize(directory, member, server_id, ticket),
    do: request(directory, member, "authorize", %{serverId: server_id, ticket: ticket})

  defp request(directory, member, operation, params \\ %{}) do
    call(
      directory,
      Map.merge(params, %{op: operation, groupId: member.groupId, token: member.token})
    )
  end

  defp call(directory, params),
    do:
      GroupDirectory.request(
        Map.new(params, fn {key, value} -> {Atom.to_string(key), value} end),
        directory
      )

  defp http(method, body \\ "") do
    assert {:ok, socket} =
             :gen_tcp.connect(~c"127.0.0.1", Listener.port(Listener), [:binary, active: false])

    :ok =
      :gen_tcp.send(socket, [
        "#{method} /groups/v1 HTTP/1.1\r\n",
        "Host: relay.test\r\nConnection: close\r\nOrigin: null\r\n",
        "Content-Type: application/json\r\nContent-Length: #{byte_size(body)}\r\n\r\n",
        body
      ])

    [headers, data] = socket |> recv_all([]) |> String.split("\r\n\r\n", parts: 2)
    ["HTTP/1.1", status | _] = String.split(headers, " ", parts: 3)
    {String.to_integer(status), headers, if(data == "", do: data, else: Jason.decode!(data))}
  end

  defp recv_all(socket, chunks) do
    case :gen_tcp.recv(socket, 0, 2_000) do
      {:ok, data} -> recv_all(socket, [data | chunks])
      {:error, :closed} -> chunks |> Enum.reverse() |> IO.iodata_to_binary()
    end
  end
end
