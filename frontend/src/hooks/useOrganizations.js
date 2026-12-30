import useSWR from 'swr';
import { organizationService } from '../services/api';

const fetchOrganizations = async () => {
  const res = await organizationService.getOrganizations();
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.data?.organizations)) return res.data.organizations;
  if (Array.isArray(res?.data)) return res.data;
  if (Array.isArray(res?.organizations)) return res.organizations;
  return [];
};

/**
 * Shared SWR hook for fetching organizations with 60s deduplication.
 */
export function useOrganizations(enabled = true) {
  const { data, error, isLoading, isValidating, mutate } = useSWR(
    enabled ? 'organizations:list' : null,
    fetchOrganizations,
    {
      dedupingInterval: 60000,
      revalidateOnFocus: false,
    }
  );

  return {
    organizations: data || [],
    loading: isLoading,
    isValidating,
    error,
    mutate,
  };
}

export default useOrganizations;
