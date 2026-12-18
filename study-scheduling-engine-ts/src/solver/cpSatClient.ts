import { SolverRequest, SchedulingResult } from "../domain/types";

/**
 * TypeScript adapter for a dedicated OR-Tools CP-SAT service.
 *
 * The actual CP-SAT model runs in Python using Google's official OR-Tools
 * implementation. This avoids pretending that a generic npm package exposes
 * the same modelling API as the official Python CP-SAT API.
 */
export interface CpSatClientOptions {
  baseUrl: string;
  apiKey?: string;
  timeoutMs?: number;
}

export class CpSatClient {
  constructor(private readonly options: CpSatClientOptions) {}

  async solve(request: SolverRequest): Promise<SchedulingResult> {
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      this.options.timeoutMs ?? 30_000
    );

    try {
      const response = await fetch(
        `${this.options.baseUrl.replace(/\/$/, "")}/solve`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(this.options.apiKey
              ? { authorization: `Bearer ${this.options.apiKey}` }
              : {})
          },
          body: JSON.stringify(request),
          signal: controller.signal
        }
      );

      if (!response.ok) {
        const body = await response.text();
        throw new Error(`CP-SAT service failed (${response.status}): ${body}`);
      }

      return (await response.json()) as SchedulingResult;
    } finally {
      clearTimeout(timeout);
    }
  }
}
