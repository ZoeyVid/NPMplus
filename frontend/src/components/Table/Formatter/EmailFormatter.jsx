export function EmailFormatter({ email }) {
	return <a href={`mailto:${email}`}>{email}</a>;
}
