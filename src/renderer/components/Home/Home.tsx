import { Component } from 'solid-js';

export const Home: Component = () => {
  return (
    <div class="h-screen w-screen flex flex-col items-center justify-center bg-gradient-to-br from-slate-50 via-gray-100 to-zinc-200 select-none">
        <div class="text-center">
            <h1 class="text-7xl font-light text-slate-800 tracking-tighter opacity-80 mb-2">
                Pure
            </h1>
            <div class="h-px w-12 bg-slate-300 mx-auto mb-4"></div>
            <p class="text-xs font-medium text-slate-400 tracking-[0.3em] uppercase opacity-60">
                A Minimalist Experience
            </p>
        </div>
    </div>
  );
};
