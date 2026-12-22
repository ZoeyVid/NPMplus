import { useState } from "react";
import Form from "react-bootstrap/Form";
import { Alert, Button, Modal, showModal } from "src/components";
import { useCreateCrowdsecBan, useCrowdsecCaptchaStatus } from "src/hooks";
import { intl, T } from "src/locale";
import { showError, showSuccess } from "src/notifications";

interface ShowProps {
	onCreated?: () => void;
	initialTarget?: string;
}

interface ModalProps extends ShowProps {
	remove: () => void;
}

const DURATION_OPTIONS = ["1h", "4h", "24h", "7d", "30d"];

const showManualBanModal = (props: ShowProps) => {
	showModal(ManualBanModal, props);
};

const ManualBanModal = ({ remove, onCreated, initialTarget = "" }: ModalProps) => {
	const createBan = useCreateCrowdsecBan();
	// captcha is offered only when the deployment declares a Recaptcha site key
	// configured (CROWDSEC_CAPTCHA_ENABLED); until the answer loads the option
	// stays disabled, so an unenforceable action can never be submitted
	const captchaStatus = useCrowdsecCaptchaStatus();
	const captchaAvailable = captchaStatus.data?.available === true;
	const [value, setValue] = useState(initialTarget);
	const [duration, setDuration] = useState("4h");
	const [type, setType] = useState("ban");
	const [reason, setReason] = useState("");
	const [invalidFields, setInvalidFields] = useState<string[]>([]);
	// translation id + values, not a pre-formatted string: the alert renders
	// through <T>, and formatting here would feed the message back in as an id
	const [error, setError] = useState<{ id: string; data?: Record<string, string> } | null>(null);

	const onSubmit = async () => {
		if (createBan.isPending) return;
		setError(null);
		setInvalidFields([]);
		try {
			const target = value.trim();
			const result = await createBan.mutateAsync({ value: target, duration, type, reason: reason.trim() });
			showSuccess(intl.formatMessage({ id: "crowdsec.ban-created" }, { target }));
			// the ban itself succeeded, but a missing audit record is an
			// accountability gap the operator has to know about - the unban path
			// already warns about it
			if (!result.auditLogged) showError(intl.formatMessage({ id: "crowdsec.audit-warning" }));
			onCreated?.();
			remove();
		} catch (err: any) {
			const fields = err?.payload?.error?.fields;
			if (Array.isArray(fields) && fields.length > 0) {
				const labels: Record<string, string> = {
					value: "crowdsec.ban-target",
					duration: "crowdsec.ban-duration",
					type: "crowdsec.ban-action",
					reason: "crowdsec.ban-reason",
				};
				const knownFields = fields.filter(
					(field): field is string => typeof field === "string" && Object.hasOwn(labels, field),
				);
				setInvalidFields(knownFields);
				setError({
					id: "crowdsec.ban-invalid",
					data: { fields: knownFields.map((field) => intl.formatMessage({ id: labels[field] })).join(", ") },
				});
			} else {
				setError({ id: err?.message || "error.unknown" });
			}
		}
	};

	return (
		<Modal backdrop="static" centered={false} locked={false} scrollable={false} size="">
			<Modal.Header>
				<T id="crowdsec.ban-title" />
			</Modal.Header>
			<div className="modal-body">
				{error && (
					<Alert variant="danger" onClose={() => setError(null)} className="">
						<T id={error.id} data={error.data} />
					</Alert>
				)}
				<Form>
					<Form.Group className="mb-3" controlId="manual-ban-target">
						<Form.Label>
							<T id="crowdsec.ban-target" />
						</Form.Label>
						<Form.Control
							type="text"
							value={value}
							isInvalid={invalidFields.includes("value")}
							aria-invalid={invalidFields.includes("value")}
							autoComplete="off"
							placeholder={intl.formatMessage({ id: "crowdsec.ban-target.placeholder" })}
							onChange={(event) => setValue(event.target.value)}
						/>
						<Form.Text>
							<T id="crowdsec.ban-target.help" />
						</Form.Text>
					</Form.Group>
					<Form.Group className="mb-3" controlId="manual-ban-duration">
						<Form.Label>
							<T id="crowdsec.ban-duration" />
						</Form.Label>
						<Form.Select
							value={duration}
							isInvalid={invalidFields.includes("duration")}
							onChange={(event) => setDuration(event.target.value)}
						>
							{DURATION_OPTIONS.map((option) => (
								<option key={option} value={option}>
									{option}
								</option>
							))}
						</Form.Select>
					</Form.Group>
					<Form.Group className="mb-3" controlId="manual-ban-action">
						<Form.Label>
							<T id="crowdsec.ban-action" />
						</Form.Label>
						<Form.Select
							value={type}
							isInvalid={invalidFields.includes("type")}
							onChange={(event) => setType(event.target.value)}
						>
							<option value="ban">ban</option>
							<option value="captcha" disabled={!captchaAvailable}>
								{captchaAvailable ? "captcha" : <T id="crowdsec.ban-action.captcha-disabled" />}
							</option>
						</Form.Select>
						{!captchaAvailable && (
							<Form.Text className="text-secondary">
								<T id="crowdsec.ban-action.captcha-help" />
							</Form.Text>
						)}
					</Form.Group>
					<Form.Group className="mb-3" controlId="manual-ban-reason">
						<Form.Label>
							<T id="crowdsec.ban-reason" />
						</Form.Label>
						<Form.Control
							type="text"
							value={reason}
							isInvalid={invalidFields.includes("reason")}
							autoComplete="off"
							placeholder={intl.formatMessage({ id: "crowdsec.ban-reason.placeholder" })}
							onChange={(event) => setReason(event.target.value)}
						/>
					</Form.Group>
				</Form>
			</div>
			<div className="modal-footer">
				<Button onClick={remove} disabled={createBan.isPending}>
					<T id="cancel" />
				</Button>
				<Button
					actionType="danger"
					className="ms-auto"
					isLoading={createBan.isPending}
					disabled={createBan.isPending || value.trim().length === 0}
					onClick={onSubmit}
				>
					<T id="crowdsec.ban-submit" />
				</Button>
			</div>
		</Modal>
	);
};

export { showManualBanModal };
