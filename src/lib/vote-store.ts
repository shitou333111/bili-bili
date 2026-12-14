import { promises as fs } from "fs";
import path from "path";

/**
 * 帮助页投票记录存储（.data/vote.json）：
 * 按用户 mid 记录单选结果，同一用户重复投票 = 覆盖写（即改票）。
 */
const VOTE_FILE = path.join(process.cwd(), ".data", "vote.json");

/** 投票选项：yes=赞成 / no=反对 */
export type VoteChoice = "yes" | "no";

/** 模块级串行写链：并发投票按到达顺序落盘，避免读改写互相覆盖 */
let writeChain: Promise<void> = Promise.resolve();

async function readVotes(): Promise<Record<string, VoteChoice>> {
  try {
    const raw = await fs.readFile(VOTE_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, VoteChoice>;
    }
  } catch { /* 文件不存在或损坏 → 视为空表 */ }
  return {};
}

async function writeVotes(votes: Record<string, VoteChoice>): Promise<void> {
  await fs.mkdir(path.dirname(VOTE_FILE), { recursive: true });
  await fs.writeFile(VOTE_FILE, JSON.stringify(votes, null, 2), "utf8");
}

/** 查询某用户的投票选择（未投过返回 null） */
export async function getVoteChoice(mid: number): Promise<VoteChoice | null> {
  const votes = await readVotes();
  const choice = votes[String(mid)];
  return choice === "yes" || choice === "no" ? choice : null;
}

/** 统计赞成 / 反对票数 */
export async function getVoteStats(): Promise<{ yes: number; no: number }> {
  const votes = await readVotes();
  let yes = 0;
  let no = 0;
  for (const choice of Object.values(votes)) {
    if (choice === "yes") yes++;
    else if (choice === "no") no++;
  }
  return { yes, no };
}

/** 记录投票（覆盖写：同一 mid 再次投票即改票） */
export async function castVote(mid: number, choice: VoteChoice): Promise<void> {
  const task = writeChain.then(async () => {
    const votes = await readVotes();
    votes[String(mid)] = choice;
    await writeVotes(votes);
  });
  // 链上一环失败不阻断后续投票
  writeChain = task.catch(() => {});
  await task;
}
