import { Component } from 'solid-js';
import { AgentConnect } from '../AgentConnect/AgentConnect';
import { Hotkeys } from '../Hotkeys/Hotkeys';
import { Recommendations } from '../Recommendations/Recommendations';

export const Home: Component = () => {
  return (
    <div class="h-screen w-screen overflow-y-auto bg-gradient-to-br from-slate-50 via-gray-100 to-zinc-200 select-none">
      <div class="min-h-full flex flex-col items-center justify-center gap-14 py-16">
        <div class="text-center">
            <h1 class="text-7xl font-light text-slate-800 tracking-tighter opacity-80 mb-2">
                Sygn
            </h1>
            <div class="h-px w-12 bg-slate-300 mx-auto mb-4"></div>
            {/* <p class="text-xs font-medium text-slate-400 tracking-[0.3em] uppercase opacity-60">
                A Minimalist Experience
            </p> */}
        </div>
        <Recommendations />
        <Hotkeys />
        <AgentConnect />
      </div>
    </div>
  );
};
