import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	type CrowdsecAlertContext,
	type CrowdsecCaptchaStatus,
	type CrowdsecDecisionPage,
	type CrowdsecDecisionParams,
	getCrowdsecAlerts,
	getCrowdsecCaptchaStatus,
	getCrowdsecDecisions,
	unbanCrowdsecDecision,
} from "src/api/backend";

const useCrowdsecDecisions = (params: CrowdsecDecisionParams = {}, options = {}) =>
	useQuery<CrowdsecDecisionPage, Error>({
		queryKey: ["crowdsec-decisions", params],
		queryFn: ({ signal }) => getCrowdsecDecisions(params, signal),
		// live view: keep the ban list moving without a manual refresh
		refetchInterval: 10 * 1000,
		staleTime: 10 * 1000,
		retry: 1,
		...options,
	});

// the alert that produced a ban, fetched on demand when a row is expanded
const useCrowdsecAlerts = (
	decisionId: number,
	scope: string | undefined,
	value: string | undefined,
	enabled: boolean,
) =>
	useQuery<CrowdsecAlertContext, Error>({
		queryKey: ["crowdsec-alerts", decisionId, scope, value],
		queryFn: ({ signal }) => getCrowdsecAlerts(scope as string, value as string, signal),
		enabled,
		staleTime: 60 * 1000,
		retry: false,
	});

const useUnbanCrowdsecDecision = () => {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (id: number) => unbanCrowdsecDecision(id),
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: ["crowdsec-decisions"] });
			await queryClient.invalidateQueries({ queryKey: ["crowdsec-insights"] });
			await queryClient.invalidateQueries({ queryKey: ["audit-logs"] });
		},
	});
};

// captcha availability is a deployment property (CROWDSEC_CAPTCHA_ENABLED plus
// a configured Recaptcha site key), not per-request state; cache it long
const useCrowdsecCaptchaStatus = () =>
	useQuery<CrowdsecCaptchaStatus, Error>({
		queryKey: ["crowdsec-captcha-status"],
		queryFn: ({ signal }) => getCrowdsecCaptchaStatus(signal),
		staleTime: 10 * 60 * 1000,
		retry: false,
	});

export { useCrowdsecAlerts, useCrowdsecCaptchaStatus, useCrowdsecDecisions, useUnbanCrowdsecDecision };
