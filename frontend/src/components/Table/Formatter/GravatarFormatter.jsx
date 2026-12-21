export function GravatarFormatter({ url, name }) {
	return (
		<div className="d-flex py-1 align-items-center">
			<span
				title={name}
				className="avatar avatar-square avatar-2 me-2"
				style={{
					backgroundImage: `url(${url || "/images/default-avatar.jpg"})`,
				}}
			/>
		</div>
	);
}
