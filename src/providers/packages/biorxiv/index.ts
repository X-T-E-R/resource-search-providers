import type { ProviderAPI } from "../../_sdk/types";
import type { SearchOptions } from "../../../models/types";
import { searchPreprints } from "../../shared/preprintSearch";

export function createProvider(api: ProviderAPI) {
  return {
    search(query: string, options?: SearchOptions) {
      return searchPreprints(api, "biorxiv", query, options);
    },
  };
}
