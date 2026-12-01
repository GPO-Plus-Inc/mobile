import { QueryClient } from "@tanstack/react-query";

// Shared app query client (provided in src/app/_layout.jsx). Lives in its own
// module so wipeLocalData can clear the cache after account deletion.
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5, // 5 minutes
      cacheTime: 1000 * 60 * 30, // 30 minutes
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});
