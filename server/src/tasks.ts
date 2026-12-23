import { currentTask, type ProjectTask, type TaskBrief, type TaskMake, type TaskState } from "@mc/shared";
import { admin } from "./supabase.ts";

// Tasks (migration 0033). Every write is a database function that checks the person's access to the chat. Starting a task is
// only reachable from the route a person's tap calls (routes/tasks.ts); nothing the AI can use starts one.

/** What the AI's tools need for the chat it answers in. Errors carry the database's short code. */
export type TaskStore = {
  current(): Promise<ProjectTask | null>;
  propose(title: string, brief: TaskBrief, make: TaskMake): Promise<string>;
  check(taskId: string, results: { ok: boolean; note?: string }[]): Promise<TaskState>;
};

export async function chatTask(chatId: string): Promise<ProjectTask | null> {
  const { data, error } = await admin.from("project_tasks").select("id, chat_id, title, brief, make_in, state, created_at").eq("chat_id", chatId).in("state", ["draft", "active", "done"]).order("created_at", { ascending: false }).limit(20);
  if (error) throw new Error(error.message);
  return currentTask((data ?? []) as ProjectTask[]);
}

export function tasksFor(chatId: string, userId: string): TaskStore {
  return {
    current: () => chatTask(chatId),
    async propose(title, brief, make) {
      const { data, error } = await admin.rpc("app_task_propose", { p_user: userId, p_chat: chatId, p_title: title, p_brief: brief, p_make: make });
      if (error) throw new Error(error.message);
      return data as string;
    },
    async check(taskId, results) {
      const { data, error } = await admin.rpc("app_task_check", { p_user: userId, p_task: taskId, p_results: results });
      if (error) throw new Error(error.message);
      return data as TaskState;
    },
  };
}
