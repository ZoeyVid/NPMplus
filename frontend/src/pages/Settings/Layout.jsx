import { Link, useParams } from "react-router";
import { ErrorNotFound } from "src/components";
import { T } from "src/locale";
import DefaultSite from "./DefaultSite";

const tabs = [{ id: "default-site", label: "settings.default-site", element: <DefaultSite /> }];

export default function Layout() {
	// Taken from https://preview.tabler.io/settings.html
	// Refer to that when updating this content
	const { tab = tabs[0].id } = useParams();
	const activeTab = tabs.find(({ id }) => id === tab);

	if (!activeTab) return <ErrorNotFound />;

	return (
		<div className="card mt-4">
			<div className="card-status-top bg-teal" />
			<div className="card-table">
				<div className="card-header">
					<div className="row w-full">
						<h2 className="mt-1 mb-0">
							<T id="settings" />
						</h2>
					</div>
				</div>
				<div className="row g-0">
					<div className="col-12 col-md-3 border-end">
						<div className="card-body mt-0 pt-0">
							<div className="list-group list-group-transparent">
								{tabs.map(({ id, label }) => (
									<Link
										key={id}
										to={`/admin/settings/${id}`}
										className={`list-group-item list-group-item-action d-flex align-items-center${id === tab ? " active" : ""}`}
									>
										<T id={label} />
									</Link>
								))}
							</div>
						</div>
					</div>
					<div className="col-12 col-md-9 d-flex flex-column">{activeTab.element}</div>
				</div>
			</div>
		</div>
	);
}
