from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

from . import alkkagi, othello, arrow_dodge, omok, volleyball, rock_run, rummikub, bomb_battle, augment_marble


@dataclass(frozen=True)
class GameDefinition:
    key: str
    label: str
    path: str
    modes: tuple[str, ...]
    difficulty_labels: dict[str, str]
    verify_result: Callable[[dict, dict], str | None]
    tracks_best_score: bool = False


GAMES = {
    "pathblock": GameDefinition("pathblock", "길막기게임", "/pathblock", ("CPU", "PVP"), volleyball.DIFFICULTY_LABELS, augment_marble.verify_result),
    "marble": GameDefinition("marble", "증강마블", "/augment-marble", ("PVP",), {"normal": "중간"}, augment_marble.verify_result),
    "bomb_battle": GameDefinition("bomb_battle", "폭탄전", "/bomb-battle", ("PVP",), bomb_battle.DIFFICULTY_LABELS, bomb_battle.verify_result),
    "alkkagi": GameDefinition("alkkagi", "알까기", "/alkkagi", ("CPU", "PVP"), alkkagi.DIFFICULTY_LABELS, alkkagi.verify_result),
    "othello": GameDefinition("othello", "오델로", "/othello", ("CPU", "PVP"), omok.DIFFICULTY_LABELS, othello.verify_result),
    "rummikub": GameDefinition("rummikub", "루미큐브", "/rummikub", ("PVP",), {"normal": "중간", "hard": "어려움"}, rummikub.verify_result),
    "rock_run": GameDefinition("rock_run", "바위달리기", "/rock-run", ("SOLO",), {}, rock_run.verify_result, True),
    "volleyball": GameDefinition("volleyball", "배구", "/volleyball", ("CPU", "PVP"), volleyball.DIFFICULTY_LABELS, volleyball.verify_result),
    "omok": GameDefinition("omok", "오목", "/omok", ("CPU", "PVP"), omok.DIFFICULTY_LABELS, omok.verify_result),
    "arrow_dodge": GameDefinition("arrow_dodge", "화살피하기", "/arrow-dodge", ("SOLO",), arrow_dodge.DIFFICULTY_LABELS, arrow_dodge.verify_result, True),
}
