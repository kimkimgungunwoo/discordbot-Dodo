from __future__ import annotations

import asyncio
import hmac
import logging
import os
import uuid
import datetime

import aiohttp
from aiohttp import web
import discord
from discord.ext import commands

from .registry import GAMES
from .rummikub import lobby_action as rummikub_lobby_action
from .bomb_battle import lobby_action as bomb_battle_lobby_action, DIFFICULTY_LABELS as BOMB_LEVELS
from .stats_view import GameStatsView
from api.dodo import DodoGameStore, DodoStorageError

log = logging.getLogger(__name__)


def game_title(game):
    return ("" if game == "pathblock" else "도도새") + GAMES[game].label


def game_name(room):
    return GAMES[room.get("game", "volleyball")].label


def game_path(room):
    return GAMES[room.get("game", "volleyball")].path


class ModeView(discord.ui.View):
    def __init__(self, cog, ctx, game="volleyball"):
        super().__init__(timeout=180)
        self.cog, self.ctx = cog, ctx
        self.game = game
        self.selection_lock = asyncio.Lock()
        self.selected = False
        self.message = None

    def stop(self):
        self.cog.selection_views.discard(self)
        super().stop()

    async def interaction_check(self, interaction):
        if interaction.user.id != self.ctx.author.id:
            await interaction.response.send_message("명령어를 입력한 사람만 선택할 수 있습니다.", ephemeral=True)
            return False
        return True

    async def on_timeout(self):
        self.cog.selection_views.discard(self)
        for item in self.children:
            item.disabled = True
        if self.message:
            try:
                await self.message.edit(view=self)
            except discord.HTTPException:
                pass

    @discord.ui.button(label="봇전", style=discord.ButtonStyle.primary)
    async def cpu(self, interaction, button):
        async with self.selection_lock:
            if self.selected:
                await interaction.response.send_message("이미 선택한 메뉴입니다.", ephemeral=True)
                return
            self.clear_items()
            for difficulty, label in GAMES[self.game].difficulty_labels.items():
                item = discord.ui.Button(label=label, style=discord.ButtonStyle.primary)
                async def choose(event, difficulty=difficulty):
                    await self.choose(event, "CPU", difficulty)
                item.callback = choose
                self.add_item(item)
            await interaction.response.edit_message(
                embed=discord.Embed(title=f"{game_title(self.game)} · 봇전", description="난이도를 선택해주세요."), view=self)

    @discord.ui.button(label="대결", style=discord.ButtonStyle.success)
    async def pvp(self, interaction, button):
        await self.choose(interaction, "PVP")

    async def choose(self, interaction, mode, difficulty="normal"):
        await interaction.response.defer(ephemeral=True)
        async with self.selection_lock:
            if self.selected:
                await interaction.followup.send("이미 선택한 메뉴입니다.", ephemeral=True)
                return
            room = await self.cog.create_room(self.ctx, mode=mode, difficulty=difficulty, game=self.game)
            if room is None:
                await interaction.followup.send("방을 만들지 못했습니다. 채널의 안내를 확인해주세요.", ephemeral=True)
                return
            self.selected = True
            self.stop()
            try:
                await interaction.message.edit(view=None)
            except discord.HTTPException:
                log.warning("Could not remove Dodo mode selection buttons")
        if mode == "CPU":
            await interaction.followup.send(f"게임을 시작했습니다. 위 방 메시지의 [{GAMES[self.game].label} 하러 가기] 버튼으로 들어오세요.", ephemeral=True)
        else:
            await interaction.followup.send("대결 방을 만들었습니다. 상대 참가 후 시작해주세요.", ephemeral=True)


class RockRunModeView(discord.ui.View):
    def __init__(self, cog, ctx):
        super().__init__(timeout=180)
        self.cog, self.ctx, self.selected = cog, ctx, False
        self.selection_lock = asyncio.Lock()
        self.message = None

    def stop(self):
        self.cog.selection_views.discard(self)
        super().stop()

    async def interaction_check(self, interaction):
        if interaction.user.id == self.ctx.author.id:
            return True
        await interaction.response.send_message("명령어를 입력한 사람만 선택할 수 있습니다.", ephemeral=True)
        return False

    async def on_timeout(self):
        self.cog.selection_views.discard(self)
        for item in self.children: item.disabled = True
        if self.message:
            try: await self.message.edit(view=self)
            except discord.HTTPException: pass

    async def choose(self, interaction, run_mode):
        await interaction.response.defer(ephemeral=True)
        async with self.selection_lock:
            if self.selected:
                await interaction.followup.send("이미 선택한 모드입니다.", ephemeral=True)
                return
            room = await self.cog.create_room(self.ctx, game="rock_run", mode="SOLO", run_mode=run_mode)
            if room is None:
                await interaction.followup.send("방을 만들지 못했습니다. 채널의 안내를 확인해주세요.", ephemeral=True)
                return
            self.selected = True
            self.stop()
            try: await interaction.message.edit(view=None)
            except discord.HTTPException: pass
        await interaction.followup.send("바위달리기 방을 만들었습니다. 게임 시작 버튼을 눌러주세요.", ephemeral=True)

    @discord.ui.button(label="일반 모드", style=discord.ButtonStyle.primary)
    async def normal(self, interaction, _button): await self.choose(interaction, "normal")

    @discord.ui.button(label="엔드리스", style=discord.ButtonStyle.success)
    async def endless(self, interaction, _button): await self.choose(interaction, "endless")


class LobbyView(discord.ui.View):
    def __init__(self, cog: "Game", room_id: str, playing: bool = False):
        super().__init__(timeout=None)
        self.cog = cog
        self.room_id = room_id
        if cog.rooms.get(room_id, {}).get("game") == "bomb_battle" and not playing:
            for level, label in BOMB_LEVELS.items():
                item = discord.ui.Button(label=f"{label} 봇 추가", style=discord.ButtonStyle.secondary, row=1,
                                         custom_id=f"dodo:bomb:bot_{level}:{room_id}")
                async def configure(event, level=level):
                    await self.cog.action(self.room_id, f"bot_{level}", event)
                item.callback = configure
                self.add_item(item)
            item = discord.ui.Button(label="봇 제거", style=discord.ButtonStyle.secondary, row=1,
                                     custom_id=f"dodo:bomb:bot_remove:{room_id}")
            async def remove_bot(event):
                await self.cog.action(self.room_id, "bot_remove", event)
            item.callback = remove_bot
            self.add_item(item)
        if cog.rooms.get(room_id, {}).get("game") in ("rummikub", "marble") and not playing:
            for action, label in (("bot_normal", "중간 봇 추가"), ("bot_hard", "어려움 봇 추가"), ("bot_remove", "봇 제거")):
                if cog.rooms[room_id]["game"] == "marble" and action == "bot_hard":
                    continue
                item = discord.ui.Button(label=label, style=discord.ButtonStyle.secondary, row=1,
                                         custom_id=f"dodo:{cog.rooms[room_id]['game']}:{action}:{room_id}")
                async def configure(event, action=action):
                    await self.cog.action(self.room_id, action, event)
                item.callback = configure
                self.add_item(item)
        if cog.rooms.get(room_id, {}).get("mode") in ("CPU", "SOLO"):
            for item in list(self.children):
                if item.custom_id in ("dodo:join", "dodo:cancel"):
                    self.remove_item(item)
        if playing:
            for item in list(self.children):
                if item.custom_id not in ("dodo:spectate", "dodo:close"):
                    self.remove_item(item)
            self.add_item(discord.ui.Button(
                label=f"{game_name(cog.rooms.get(room_id, {}))} 하러 가기", style=discord.ButtonStyle.link,
                url=f"{cog.public_url}{game_path(cog.rooms.get(room_id, {}))}?room={room_id}",
            ))

    @discord.ui.button(label="참가", style=discord.ButtonStyle.success, custom_id="dodo:join")
    async def join(self, interaction: discord.Interaction, button: discord.ui.Button):
        await self.cog.action(self.room_id, "join", interaction)

    @discord.ui.button(label="참가 취소", style=discord.ButtonStyle.secondary, custom_id="dodo:cancel")
    async def cancel(self, interaction: discord.Interaction, button: discord.ui.Button):
        await self.cog.action(self.room_id, "cancel", interaction)

    @discord.ui.button(label="관전", style=discord.ButtonStyle.secondary, custom_id="dodo:spectate")
    async def spectate(self, interaction: discord.Interaction, button: discord.ui.Button):
        await self.cog.action(self.room_id, "spectate", interaction)

    @discord.ui.button(label="게임 시작", style=discord.ButtonStyle.primary, custom_id="dodo:start")
    async def start_game(self, interaction: discord.Interaction, button: discord.ui.Button):
        await self.cog.action(self.room_id, "start", interaction)

    @discord.ui.button(label="방 닫기", style=discord.ButtonStyle.danger, custom_id="dodo:close")
    async def close_room(self, interaction: discord.Interaction, button: discord.ui.Button):
        await self.cog.action(self.room_id, "close", interaction)


class Game(commands.Cog):
    def __init__(self, bot):
        self.bot = bot
        self.rooms: dict[str, dict] = {}
        self.room_tasks: dict[str, asyncio.Task] = {}
        self.views: dict[str, LobbyView] = {}
        self.selection_views: set[ModeView] = set()
        self.action_notices: dict[tuple[int, int], discord.WebhookMessage] = {}
        self.locks: dict[str, asyncio.Lock] = {}
        self.runner: web.AppRunner | None = None
        self.http: aiohttp.ClientSession | None = None
        self.secret = os.getenv("ACTIVITY_INTERNAL_SECRET", "")
        self.server_url = os.getenv("ACTIVITY_SERVER_URL", "").rstrip("/")
        self.public_url = os.getenv("ACTIVITY_PUBLIC_URL", "").rstrip("/")
        self.stats = DodoGameStore()

    async def cog_load(self):
        try:
            await self.stats.open()
        except DodoStorageError:
            log.exception("Dodo game statistics database startup failed")
        self.http = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=8))
        app = web.Application(client_max_size=8192)
        app.router.add_post("/internal/game-results", self.game_result)
        app.router.add_post("/internal/game-rematches", self.game_rematch)
        self.bot.add_view(LobbyView(self, "", playing=False))
        self.bot.add_view(LobbyView(self, "", playing=True))
        self.runner = web.AppRunner(app)
        try:
            await self.runner.setup()
            await web.TCPSite(
                self.runner, os.getenv("BOT_INTERNAL_HOST", "0.0.0.0"),
                int(os.getenv("BOT_INTERNAL_PORT", "3002")),
            ).start()
        except Exception:
            await self.runner.cleanup()
            await self.http.close()
            raise

    async def cog_unload(self):
        tasks = list(self.room_tasks.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        for view in list(self.selection_views):
            view.stop()
        for view in self.views.values():
            view.stop()
        self.views.clear()
        self.action_notices.clear()
        self.room_tasks.clear()
        self.rooms.clear()
        if self.runner:
            await self.runner.cleanup()
        if self.http:
            await self.http.close()
        await self.stats.close()

    def _lock_for(self, guild_id) -> asyncio.Lock:
        key = str(guild_id)
        lock = self.locks.get(key)
        if lock is None:
            lock = self.locks[key] = asyncio.Lock()
        return lock

    @staticmethod
    def _guild_of(room_id: str) -> str:
        return room_id.split(":", 1)[0]

    def embed(self, room):
        playing = room["status"] == "PLAYING"
        solo = room.get("mode") == "SOLO"
        description = "게임 진행 중" if playing else ("시작 대기 · 5분 후 자동 종료" if solo else "참가 대기 · 5분 후 자동 종료")
        if room.get("last_result"):
            description = room["last_result"] + "\n\n" + description
        embed = discord.Embed(title=game_title(room.get("game", "volleyball")), description=description, color=discord.Color.green())
        if room.get("game") in ("rummikub", "bomb_battle", "marble"):
            for i, color in enumerate(("🔵", "🔴", "🟢", "🟠")):
                seat = room["seats"][i] if i < len(room["seats"]) else None
                value = (f'<@{seat["userId"]}>' if seat["userId"] else seat["name"]) if seat else "참가 대기"
                embed.add_field(name=f"{color} {i + 1}P", value=value)
            embed.set_footer(text="2~4인 · 방향키 이동 · Space 폭탄 · PC 전용" if room.get("game") == "bomb_battle" else "2~4인 · 행동 제한 45초" if room.get("game") == "marble" else "2~4인 · 턴 제한 60초")
            return embed
        embed.add_field(name="플레이어" if solo else "1P · 방장", value=f'<@{room["hostId"]}>')
        if room.get("game") == "rock_run":
            embed.add_field(name="모드", value="엔드리스 · 4단계 속도" if room.get("runMode") == "endless" else "일반 · 6단계")
        if not solo:
            difficulty_label = GAMES[room.get("game", "volleyball")].difficulty_labels[room.get("difficulty", "normal")]
            embed.add_field(name="2P", value=f'<@{room["p2Id"]}>' if room["p2Id"] else (f'도도봇 · {difficulty_label}' if room.get("mode") == "CPU" else "참가 대기"))
        embed.set_footer(text=f'방 ID: {room["roomId"]}')
        return embed

    async def select_mode(self, ctx: commands.Context, game="volleyball"):
        if game in ("rummikub", "bomb_battle", "marble"):
            return await self.create_room(ctx, game=game, mode="PVP")
        if not ctx.guild:
            await ctx.send("서버 채널에서 사용해주세요.")
            return
        view = ModeView(self, ctx, game)
        self.selection_views.add(view)
        try:
            view.message = await ctx.send(
                embed=discord.Embed(title=game_title(game), description="봇전 또는 대결을 선택해주세요."), view=view)
        except Exception:
            view.stop()
            raise

    async def select_rock_run_mode(self, ctx: commands.Context):
        if not ctx.guild:
            await ctx.send("서버 채널에서 사용해주세요.")
            return
        view = RockRunModeView(self, ctx)
        self.selection_views.add(view)
        try:
            view.message = await ctx.send(embed=discord.Embed(
                title="도도새 바위달리기", description="일반 모드 또는 4단계 속도의 엔드리스 모드를 선택해주세요."), view=view)
        except Exception:
            view.stop()
            raise

    async def show_stats(self, ctx: commands.Context):
        if not ctx.guild:
            await ctx.send("서버 채널에서 사용해주세요.")
            return
        if self.stats.configured and not self.stats.ready:
            await ctx.send("게임 통계 저장소에 연결하지 못했습니다. 잠시 후 다시 시도해주세요.")
            return
        view = GameStatsView(self.stats, ctx.author.id, ctx.guild.id)
        view.message = await ctx.send(embed=view.filter_embed(), view=view)

    async def create_room(self, ctx: commands.Context, *, mode="PVP", difficulty="normal", game="volleyball", run_mode="normal"):
        definition = GAMES.get(game)
        if definition is None or mode not in definition.modes or (mode == "CPU" and difficulty not in definition.difficulty_labels) or (game == "rock_run" and run_mode not in ("normal", "endless")):
            raise ValueError("Invalid game mode or difficulty")
        if not ctx.guild:
            await ctx.send("서버 채널에서 사용해주세요.")
            return
        if not self.server_url or not self.public_url or len(self.secret) < 32:
            await ctx.send("Activity 서버 연결 설정이 필요합니다.")
            return
        async with self._lock_for(f"host:{ctx.author.id}"):
            previous = [room for room in self.rooms.values() if room["hostId"] == ctx.author.id]
            for old_room in previous:
                async with self._lock_for(old_room["guildId"]):
                    if self.rooms.get(old_room["roomId"]) is not old_room:
                        continue
                    if not await self.cancel_handoff(old_room):
                        await ctx.send("기존 방을 닫지 못해 새 방을 만들지 않았습니다. 잠시 후 다시 시도해주세요.")
                        return
                    self.remove_room(old_room["roomId"])
                    await self.edit_room(old_room, closed="방장이 새 방을 만들어 이전 방이 닫혔습니다.")
            async with self._lock_for(ctx.guild.id):
                room_id = f"{ctx.guild.id}:{ctx.author.id}:{uuid.uuid4().hex}"
                room = dict(game=game, roomId=room_id, guildId=ctx.guild.id, channelId=ctx.channel.id, messageId=None,
                            hostId=ctx.author.id, p2Id=None, spectators=set(), status="WAITING", handoff=False, mode=mode, difficulty=difficulty,
                            runMode=run_mode, matchId=None, previousMatchId=None)
                self.rooms[room_id] = room
                if game in ("rummikub", "bomb_battle", "marble"):
                    room["seats"] = [{"userId": str(ctx.author.id), "name": ctx.author.display_name[:80]}]
                if mode == "CPU":
                    try:
                        await self._do_handoff(room)
                    except (aiohttp.ClientError, asyncio.TimeoutError):
                        self.rooms.pop(room_id, None)
                        await ctx.send("서버 응답을 확인하지 못했습니다. 다시 시도해주세요.")
                        return
                view = LobbyView(self, room_id, room["status"] == "PLAYING")
                try:
                    message = await ctx.send(embed=self.embed(room), view=view)
                except Exception:
                    self.rooms.pop(room_id, None)
                    view.stop()
                    raise
                room["messageId"] = message.id
                self.views[room_id] = view
                if room["status"] == "WAITING":
                    self.room_tasks[room_id] = asyncio.create_task(self._room_alarm(room_id))
                return room

    async def edit_room(self, room, *, closed: str | None = None):
        channel = self.bot.get_channel(room["channelId"])
        if channel is None:
            try:
                channel = await self.bot.fetch_channel(room["channelId"])
            except (discord.HTTPException, discord.NotFound):
                log.warning("Could not find Dodo lobby channel %s", room["channelId"])
                return False
        view = None if closed else LobbyView(self, room["roomId"], room["status"] == "PLAYING")
        try:
            message = channel.get_partial_message(room["messageId"])
            await message.edit(embed=discord.Embed(title=game_title(room.get("game", "volleyball")), description=closed) if closed else self.embed(room), view=view)
        except discord.HTTPException:
            log.exception("Could not update Dodo lobby message %s", room.get("messageId"))
            if view:
                view.stop()
            return False
        old = self.views.pop(room["roomId"], None)
        if old:
            old.stop()
        if view:
            # Stopping the previous view removes matching component IDs from
            # discord.py's store, including IDs just registered by message.edit.
            self.bot.add_view(view, message_id=room["messageId"])
            self.views[room["roomId"]] = view
        return True

    async def _mark_message_closed(self, message: discord.Message | None):
        if message is None:
            return
        title = message.embeds[0].title if message.embeds else "도도새"
        try:
            await message.edit(embed=discord.Embed(title=title, description="종료된 방입니다."), view=None)
        except discord.HTTPException:
            log.warning("Could not close stale Dodo lobby message")

    def remove_room(self, room_id):
        room = self.rooms.pop(room_id, None)
        task = self.room_tasks.pop(room_id, None)
        if task and task is not asyncio.current_task():
            task.cancel()
        return room

    async def _room_alarm(self, room_id):
        try:
            await asyncio.sleep(300)
            async with self._lock_for(self._guild_of(room_id)):
                room = self.rooms.get(room_id)
                if room and room["status"] == "WAITING":
                    self.remove_room(room_id)
                    await self.cancel_handoff(room)
                    await self.edit_room(room, closed="시작 대기 시간이 지나 방이 닫혔습니다.")
        finally:
            if self.room_tasks.get(room_id) is asyncio.current_task():
                self.room_tasks.pop(room_id, None)

    async def cancel_handoff(self, room):
        if not self.http:
            return False
        try:
            async with self.http.delete(
                self.server_url + "/internal/game-sessions",
                json={"roomId": room["roomId"]},
                headers={"Authorization": "Bearer " + self.secret},
            ) as response:
                response.raise_for_status()
                await response.read()
            return True
        except (aiohttp.ClientError, asyncio.TimeoutError):
            log.warning("Game room cancellation failed; server expiry will clean it up")
            return False

    async def _reply_action(self, interaction, content):
        """Keep only the latest ephemeral lobby notice per user and guild."""
        key = (interaction.guild_id, interaction.user.id)
        previous = self.action_notices.get(key)
        # Application followups always return a WebhookMessage (discord.py forces wait).
        message = await interaction.followup.send(content, ephemeral=True)
        self.action_notices[key] = message
        if previous is not None:
            try:
                await previous.delete()
            except discord.HTTPException:
                pass  # The old interaction token may have expired or been dismissed.
        while len(self.action_notices) > 512:
            self.action_notices.pop(next(iter(self.action_notices)))

    async def action(self, room_id, action, interaction, *, deferred=False):
        if not deferred:
            await interaction.response.defer(ephemeral=True)
        async with self._lock_for(self._guild_of(room_id)):
            room = self.rooms.get(room_id)
            if not room or interaction.guild_id != room["guildId"]:
                await self._mark_message_closed(interaction.message)
                await self._reply_action(interaction, "종료된 방입니다.")
                return
            user_id = interaction.user.id
            if action == "spectate":
                room["spectators"].add(user_id)
                note = f"위 방 메시지의 [{game_name(room)} 하러 가기] 버튼으로 들어오세요." if room["status"] == "PLAYING" else "경기가 시작되면 방 메시지의 게임 링크로 들어오세요."
                await self._reply_action(interaction, f"관전자로 등록했습니다. {note}")
                return
            if action in ("start", "close") and user_id != room["hostId"]:
                await self._reply_action(interaction, "방장만 사용할 수 있습니다.")
                return
            if action == "close":
                self.remove_room(room_id)
                await self.cancel_handoff(room)
                await self.edit_room(room, closed="방장이 방을 닫았습니다.")
                await self._reply_action(interaction, "방을 닫았습니다.")
                return
            if room["status"] != "WAITING":
                await self._reply_action(interaction, "이미 시작한 경기에는 관전만 가능합니다.")
                return
            if room.get("game") in ("rummikub", "bomb_battle", "marble"):
                if action != "start":
                    handler = bomb_battle_lobby_action if room.get("game") == "bomb_battle" else rummikub_lobby_action
                    message = await handler(self, room, action, interaction.user)
                    await self._reply_action(interaction, message)
                    return
                if len(room["seats"]) < 2:
                    await self._reply_action(interaction, "사람 또는 봇을 추가해 2명 이상으로 시작해주세요.")
                    return
                try:
                    await self.handoff_room(room)
                except (aiohttp.ClientError, asyncio.TimeoutError):
                    await self._reply_action(interaction, "게임 서버 연결에 실패했습니다. 다시 시작해주세요.")
                    return
                await self._reply_action(interaction, f"{game_name(room)} 하러 가기 버튼으로 들어오세요.")
                return
            if action in ("join", "cancel"):
                if room["mode"] in ("CPU", "SOLO"):
                    await self._reply_action(interaction, "이 게임에는 플레이어로 참가할 수 없습니다.")
                    return
                if room["handoff"]:
                    await self._reply_action(interaction, "서버에 경기를 전달 중이라 참가자를 변경할 수 없습니다.")
                    return
                if action == "join":
                    if room["p2Id"] is not None or user_id == room["hostId"]:
                        await self._reply_action(interaction, "참가 자리가 없거나 이미 방장입니다.")
                        return
                    room["p2Id"] = user_id
                    room["spectators"].discard(user_id)
                else:
                    if room["p2Id"] != user_id:
                        await self._reply_action(interaction, "현재 2P만 참가를 취소할 수 있습니다.")
                        return
                    room["p2Id"] = None
                await self.edit_room(room)
                await self._reply_action(interaction, "참가했습니다." if action == "join" else "참가를 취소했습니다.")
                return
            if room["mode"] == "PVP" and room["p2Id"] is None:
                await self._reply_action(interaction, "대결은 상대가 참가해야 시작할 수 있습니다.")
                return
            try:
                await self.handoff_room(room)
            except (aiohttp.ClientError, asyncio.TimeoutError):
                await self._reply_action(interaction, "서버 응답을 확인하지 못했습니다. 같은 시작 버튼으로 재시도하거나 방을 닫아주세요.")
                return
            await self._reply_action(interaction, f"게임을 시작했습니다. 위 방 메시지의 [{game_name(room)} 하러 가기] 버튼으로 들어오세요.")

    async def _do_handoff(self, room):
        if not room["handoff"]:
            room["previousMatchId"] = room["matchId"]
            room["matchId"] = uuid.uuid4().hex
            room["startedAt"] = datetime.datetime.now(datetime.UTC)
        room["handoff"] = True
        payload = {key: str(room[key]) for key in ("roomId", "guildId", "hostId", "matchId")}
        payload.update(p2Id=str(room["p2Id"]) if room["p2Id"] else None, mode=room["mode"])
        payload["game"] = room.get("game", "volleyball")
        if payload["game"] in ("rummikub", "bomb_battle", "marble"):
            payload["seats"] = room["seats"]
        if payload["game"] == "rock_run":
            payload["runMode"] = room.get("runMode", "normal")
        definition = GAMES[payload["game"]]
        if definition.tracks_best_score:
            stats = await self.stats.player_stats(
                room["hostId"], payload["game"], room["mode"], room.get("runMode", "") if payload["game"] == "rock_run" else room.get("difficulty", ""),
            )
            payload["bestScore"] = int(stats["best_score"] or 0) if stats else 0
        if room["mode"] == "CPU":
            payload["difficulty"] = room["difficulty"]
        async with self.http.post(self.server_url + "/internal/game-sessions", json=payload,
                                  headers={"Authorization": "Bearer " + self.secret}) as response:
            if response.status not in (200, 201):
                raise aiohttp.ClientError("Handoff rejected")
            await response.json()
        room["status"] = "PLAYING"

    async def handoff_room(self, room):
        await self._do_handoff(room)
        task = self.room_tasks.pop(room["roomId"], None)
        if task:
            task.cancel()
        await self.edit_room(room)

    async def game_rematch(self, request):
        supplied = request.headers.get("Authorization", "")
        if len(self.secret) < 32 or not hmac.compare_digest(supplied.encode(), ("Bearer " + self.secret).encode()):
            return web.json_response({"error": "Unauthorized"}, status=401)
        try:
            payload = await request.json()
            if not isinstance(payload, dict) or not all(isinstance(payload.get(key), str) for key in ("roomId", "matchId")):
                raise ValueError
        except (ValueError, TypeError):
            return web.json_response({"error": "Invalid rematch"}, status=400)
        async with self._lock_for(self._guild_of(payload["roomId"])):
            room = self.rooms.get(payload["roomId"])
            if not room:
                return web.json_response({"error": "대기방이 닫혔습니다."}, status=404)
            if payload.get("hostId") != str(room["hostId"]) or payload.get("p2Id") != (str(room["p2Id"]) if room["p2Id"] else None):
                return web.json_response({"error": "참가자가 변경되었습니다. 채팅에서 시작해주세요."}, status=409)
            if room.get("game") in ("rummikub", "bomb_battle", "marble") and payload.get("seats") != room.get("seats"):
                return web.json_response({"error": "참가자 또는 봇 구성이 변경되었습니다. 새 대기방에서 시작해주세요."}, status=409)
            retry = room["handoff"] and room.get("previousMatchId") == payload["matchId"]
            if retry and room["status"] == "PLAYING":
                return web.json_response({"roomId": room["roomId"], "matchId": room["matchId"]})
            if not retry and (room["status"] != "WAITING" or room["handoff"] or room["matchId"] != payload["matchId"]):
                return web.json_response({"error": "경기 상태가 변경되었습니다."}, status=409)
            try:
                await self.handoff_room(room)
            except (aiohttp.ClientError, asyncio.TimeoutError):
                return web.json_response({"error": "게임 서버 연결에 실패했습니다. 재시도해주세요."}, status=503)
            return web.json_response({"roomId": room["roomId"], "matchId": room["matchId"]})

    async def game_result(self, request):
        supplied = request.headers.get("Authorization", "")
        if len(self.secret) < 32 or not hmac.compare_digest(supplied.encode(), ("Bearer " + self.secret).encode()):
            return web.json_response({"error": "Unauthorized"}, status=401)
        try:
            payload = await request.json()
            room_id = payload["roomId"]
            if not isinstance(room_id, str):
                raise ValueError
        except (ValueError, KeyError, TypeError):
            return web.json_response({"error": "Invalid result"}, status=400)
        async with self._lock_for(self._guild_of(room_id)):
            room = self.rooms.get(room_id)
            if not room or payload.get("matchId") != room.get("matchId") or not room["handoff"]:
                return web.json_response({"ok": True})
            if room.get("game") in ("marble", "pathblock"):
                if GAMES[room["game"]].verify_result(payload, room) is None:
                    return web.json_response({"error": "Invalid completion"}, status=400)
                room["status"] = "WAITING"
                room["handoff"] = False
                room.pop("last_result", None)
                old_task = self.room_tasks.pop(room_id, None)
                if old_task:
                    old_task.cancel()
                self.room_tasks[room_id] = asyncio.create_task(self._room_alarm(room_id))
                await self.edit_room(room)
                return web.json_response({"ok": True})
            if type(payload.get("aborted", False)) is not bool:
                return web.json_response({"error": "Invalid result"}, status=400)
            if payload.get("aborted"):
                result_line = "연결 종료 또는 시간 초과로 경기가 중단되었습니다."
            else:
                result_line = GAMES[room.get("game", "volleyball")].verify_result(payload, room)
                if result_line is None:
                    return web.json_response({"error": "Invalid result"}, status=400)
            try:
                await self.stats.record_match(room, payload)
            except DodoStorageError:
                log.exception("Could not persist Dodo game result %s", room.get("matchId"))
                return web.json_response({"error": "Result storage unavailable"}, status=503)
            room["status"] = "WAITING"
            room["handoff"] = False
            room["last_result"] = result_line
            old_task = self.room_tasks.pop(room_id, None)
            if old_task:
                old_task.cancel()
            self.room_tasks[room_id] = asyncio.create_task(self._room_alarm(room_id))
            await self.edit_room(room)
        return web.json_response({"ok": True})


async def setup(bot):
    await bot.add_cog(Game(bot))
