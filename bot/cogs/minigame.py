import discord
from discord.ext import commands
import random

from api.database import SessionLocal
from api.crud.user_crud import get_user
from api.crud.game_log_crud import create_game_log
from api.models.enums import GameType
from bot.cogs.command_menu import CommandMenuView, MenuItem

MOVES = ("가위", "바위", "보")
IDX = {m: i for i, m in enumerate(MOVES)}
RPSRESULT = {
    0: ("비김",  discord.Color.light_gray(), 0),
    1: ("승리",  discord.Color.blue(),       100),
    2: ("패배",  discord.Color.red(),        -100),
}

WIN_POOL  = [100, 200, 300, 400, 500]
LOSE_POOL = [-100, -200, -300, -400, -500, -600, -700]
WIN_RATE  = 0.6


class MinigameSelectView(discord.ui.View):
    def __init__(self, cog: "Minigame"):
        super().__init__(timeout=None)
        self.add_item(MinigameSelect(cog))


class MinigameSelect(discord.ui.Select):
    def __init__(self, cog: "Minigame"):
        self.cog = cog
        options = [
            discord.SelectOption(label="참참참",    value="cham"),
            discord.SelectOption(label="가위바위보", value="rps"),
            discord.SelectOption(label="제비뽑기",  value="lotdraw"),
        ]
        super().__init__(placeholder="게임선택", min_values=1, max_values=1, options=options)

    async def callback(self, interaction: discord.Interaction):
        v = self.values[0]
        if v == "cham":
            await self.cog.start_cham(interaction)
        elif v == "rps":
            await self.cog.start_rps(interaction)
        else:
            await self.cog.start_lotdraw(interaction)


class ChamChamChamView(discord.ui.View):
    def __init__(self, cog: "Minigame"):
        super().__init__(timeout=None)
        self.cog = cog

    @discord.ui.button(label="왼쪽", style=discord.ButtonStyle.success)
    async def left(self, interaction: discord.Interaction, button: discord.ui.Button):
        await self.cog.play_cham(interaction, "왼")

    @discord.ui.button(label="오른쪽", style=discord.ButtonStyle.success)
    async def right(self, interaction: discord.Interaction, button: discord.ui.Button):
        await self.cog.play_cham(interaction, "오")


class RPSView(discord.ui.View):
    def __init__(self, cog: "Minigame"):
        super().__init__(timeout=None)
        self.cog = cog

    @discord.ui.button(label="가위", style=discord.ButtonStyle.success)
    async def scissors(self, interaction: discord.Interaction, button: discord.ui.Button):
        await self.cog.play_rps(interaction, "가위")

    @discord.ui.button(label="바위", style=discord.ButtonStyle.success)
    async def rock(self, interaction: discord.Interaction, button: discord.ui.Button):
        await self.cog.play_rps(interaction, "바위")

    @discord.ui.button(label="보", style=discord.ButtonStyle.success)
    async def paper(self, interaction: discord.Interaction, button: discord.ui.Button):
        await self.cog.play_rps(interaction, "보")


class LotdrawView(discord.ui.View):
    def __init__(self, cog: "Minigame"):
        super().__init__(timeout=None)
        self.cog = cog

    @discord.ui.button(label="🎴 뽑기!", style=discord.ButtonStyle.primary)
    async def draw(self, interaction: discord.Interaction, button: discord.ui.Button):
        await self.cog.play_lotdraw(interaction)


class ChamResultView(discord.ui.View):
    def __init__(self, cog: "Minigame"):
        super().__init__(timeout=None)
        self.cog = cog

    @discord.ui.button(label="다시하기", style=discord.ButtonStyle.primary)
    async def retry(self, interaction: discord.Interaction, button: discord.ui.Button):
        await self.cog.start_cham(interaction)


class RPSResultView(discord.ui.View):
    def __init__(self, cog: "Minigame"):
        super().__init__(timeout=None)
        self.cog = cog

    @discord.ui.button(label="다시하기", style=discord.ButtonStyle.primary)
    async def retry(self, interaction: discord.Interaction, button: discord.ui.Button):
        await self.cog.start_rps(interaction)


class LotdrawResultView(discord.ui.View):
    def __init__(self, cog: "Minigame"):
        super().__init__(timeout=None)
        self.cog = cog

    @discord.ui.button(label="다시하기", style=discord.ButtonStyle.primary)
    async def retry(self, interaction: discord.Interaction, button: discord.ui.Button):
        await self.cog.start_lotdraw(interaction)


async def _require_user(interaction: discord.Interaction, session) -> object | None:
    user = await get_user(session, interaction.user.id)
    if user is None:
        await interaction.response.edit_message(
            content="`!등록` 명령어로 먼저 등록해주세요.",
            embed=None,
            view=None,
        )
    return user


class Minigame(commands.Cog):
    def __init__(self, bot: commands.Bot):
        self.bot = bot

    async def _route_dodo_game(self, ctx: commands.Context, game_name: str):
        game = {"마블": "marble", "증강마블": "marble", "브루마블": "marble", "부루마블": "marble", "폭탄전": "bomb_battle", "폭탄게임": "bomb_battle", "폭탄": "bomb_battle", "루미큐브": "rummikub", "배구": "volleyball", "오목": "omok", "길막기게임": "pathblock", "길막기": "pathblock", "오델로": "othello", "알까기": "alkkagi", "화살피하기": "arrow_dodge", "바위달리기": "rock_run", "고군분투": "rock_run"}.get(game_name.strip())
        if game is None:
            await ctx.send("`!게임` 메뉴에서 게임을 선택해주세요.")
            return
        game_cog = self.bot.get_cog("Game")
        if game_cog is None:
            await ctx.send("게임 기능을 지금 사용할 수 없습니다. 잠시 후 다시 시도해주세요.")
            return
        if game == "rock_run":
            await game_cog.select_rock_run_mode(ctx)
        elif game == "arrow_dodge":
            await game_cog.create_room(ctx, game=game, mode="SOLO")
        else:
            await game_cog.select_mode(ctx, game=game)

    @commands.group(name="game", aliases=["게임"], invoke_without_command=True)
    async def game(self, ctx: commands.Context, *, game_name: str | None = None):
        if game_name:
            await self._route_dodo_game(ctx, game_name)
            return

        async def choose(name: str, interaction: discord.Interaction):
            await interaction.response.edit_message(view=None)
            if name == "통계":
                game_cog = self.bot.get_cog("Game")
                if game_cog is None:
                    await ctx.send("게임 기능을 지금 사용할 수 없습니다.")
                    return
                await game_cog.show_stats(ctx)
            else:
                await self._route_dodo_game(ctx, name)

        items = [
            MenuItem("증강마블", "marble", lambda event: choose("증강마블", event), None, "🎲"),
            MenuItem("폭탄전", "bomb_battle", lambda event: choose("폭탄전", event), None, "💣"),
            MenuItem("루미큐브", "rummikub", lambda event: choose("루미큐브", event), None, "🃏"),
            MenuItem("바위달리기", "rock_run", lambda event: choose("바위달리기", event), None, "🏜️"),
            MenuItem("배구", "volleyball", lambda event: choose("배구", event), None, "🏐"),
            MenuItem("알까기", "alkkagi", lambda event: choose("알까기", event), None, "⚪"),
            MenuItem("길막기게임", "pathblock", lambda event: choose("길막기게임", event), None, "🧱"),
            MenuItem("오델로", "othello", lambda event: choose("오델로", event), None, "🔴"),
            MenuItem("오목", "omok", lambda event: choose("오목", event), None, "⚫"),
            MenuItem("화살피하기", "arrow", lambda event: choose("화살피하기", event), None, "🏹"),
            MenuItem("게임 통계", "stats", lambda event: choose("통계", event), None, "📊"),
        ]
        view = CommandMenuView(ctx.author.id, items, placeholder="도도새게임 메뉴를 선택하세요")
        view.message = await ctx.send("게임 메뉴", view=view)

    @game.command(name="통계")
    async def game_stats(self, ctx: commands.Context):
        game_cog = self.bot.get_cog("Game")
        if game_cog is None:
            await ctx.send("게임 기능을 지금 사용할 수 없습니다. 잠시 후 다시 시도해주세요.")
            return
        await game_cog.show_stats(ctx)

    @commands.command(name="minigame", aliases=["미니게임"])
    async def minigame(self, ctx: commands.Context):
        await ctx.send("게임을 선택하세요", view=MinigameSelectView(self))

    async def start_cham(self, interaction: discord.Interaction):
        embed = discord.Embed(
            title="참참참",
            description=f"{interaction.user.mention}\n왼쪽/오른쪽 중 하나를 고르세요",
            color=discord.Color.brand_green(),
        )
        await interaction.response.send_message(embed=embed, view=ChamChamChamView(self))

    async def start_rps(self, interaction: discord.Interaction):
        embed = discord.Embed(
            title="가위바위보",
            description=f"{interaction.user.mention}\n가위/바위/보 중 하나를 고르세요",
            color=discord.Color.brand_green(),
        )
        await interaction.response.send_message(embed=embed, view=RPSView(self))

    async def start_lotdraw(self, interaction: discord.Interaction):
        embed = discord.Embed(
            title="🎴 제비뽑기",
            description=f"{interaction.user.mention}\n제비를 뽑아보세요!",
            color=discord.Color.og_blurple(),
        )
        await interaction.response.send_message(embed=embed, view=LotdrawView(self))

    async def play_cham(self, interaction: discord.Interaction, user_pick: str):
        async with SessionLocal() as session:
            user = await _require_user(interaction, session)
            if user is None:
                return

            bot_pick = random.choice(["왼", "오"])
            if user_pick == bot_pick:
                result, color, delta = "패배", discord.Color.red(), -100
            else:
                result, color, delta = "승리", discord.Color.blue(), 100

            await create_game_log(session, user, GameType.chamchamcham, result, delta)
            new_point = user.point

        point_str = f"+{delta}P" if delta > 0 else f"{delta}P"
        embed = discord.Embed(title="참참참 결과", color=color)
        embed.add_field(name="선택", value=f"{interaction.user.display_name}: **{user_pick}** | 봇: **{bot_pick}**", inline=False)
        embed.add_field(name="결과", value=f"**{result}**", inline=True)
        embed.add_field(name="포인트", value=f"{point_str} → **{new_point:,}P**", inline=True)
        await interaction.response.edit_message(embed=embed, view=ChamResultView(self), attachments=[])

    async def play_rps(self, interaction: discord.Interaction, user_pick: str):
        async with SessionLocal() as session:
            user = await _require_user(interaction, session)
            if user is None:
                return

            bot_pick = random.choice(MOVES)
            u, b = IDX[user_pick], IDX[bot_pick]
            result, color, delta = RPSRESULT[(u - b) % 3]

            await create_game_log(session, user, GameType.rsp, result, delta)
            new_point = user.point

        point_str = f"+{delta}P" if delta > 0 else (f"{delta}P" if delta < 0 else "±0P")
        embed = discord.Embed(title="가위바위보 결과", color=color)
        embed.add_field(name="선택", value=f"{interaction.user.display_name}: **{user_pick}** | 봇: **{bot_pick}**", inline=False)
        embed.add_field(name="결과", value=f"**{result}**", inline=True)
        embed.add_field(name="포인트", value=f"{point_str} → **{new_point:,}P**", inline=True)
        await interaction.response.edit_message(embed=embed, view=RPSResultView(self), attachments=[])

    async def play_lotdraw(self, interaction: discord.Interaction):
        async with SessionLocal() as session:
            user = await _require_user(interaction, session)
            if user is None:
                return

            if random.random() < WIN_RATE:
                delta  = random.choice(WIN_POOL)
                result = "승리"
                color  = discord.Color.blue()
            else:
                delta  = random.choice(LOSE_POOL)
                result = "패배"
                color  = discord.Color.red()

            await create_game_log(session, user, GameType.lotdraw, result, delta)
            new_point = user.point

        point_str = f"+{delta}P" if delta > 0 else f"{delta}P"
        embed = discord.Embed(title="🎴 제비뽑기 결과", color=color)
        embed.add_field(name="결과", value=f"**{result}**", inline=True)
        embed.add_field(name="포인트", value=f"{point_str} → **{new_point:,}P**", inline=True)
        await interaction.response.edit_message(embed=embed, view=LotdrawResultView(self), attachments=[])


async def setup(bot: commands.Bot):
    await bot.add_cog(Minigame(bot))
