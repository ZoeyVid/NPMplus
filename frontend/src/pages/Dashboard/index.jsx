import { IconArrowsCross, IconBolt, IconBoltOff, IconDisc, IconLock, IconShield } from "@tabler/icons-react";
import { useNavigate } from "react-router";
import { HasPermission } from "src/components";
import { useHostReport } from "src/hooks";
import { T } from "src/locale";
import {
	ACCESS_LISTS,
	CERTIFICATES,
	DEAD_HOSTS,
	PROXY_HOSTS,
	REDIRECTION_HOSTS,
	STREAMS,
	VIEW,
} from "src/modules/Permissions";

const Dashboard = () => {
	const { data: hostReport } = useHostReport();
	const navigate = useNavigate();

	return (
		<div>
			<h2>
				<T id="dashboard" />
			</h2>
			<div className="row row-deck row-cards">
				<div className="col-12 my-4">
					<div className="row row-cards">
						<HasPermission section={PROXY_HOSTS} permission={VIEW} hideError>
							<div className="col-sm-6 col-lg-4">
								<a
									href="/nginx/proxy-hosts"
									className="card card-sm card-link card-link-pop"
									onClick={(e) => {
										e.preventDefault();
										void navigate("/nginx/proxy-hosts");
									}}
								>
									<div className="card-body">
										<div className="row align-items-center">
											<div className="col-auto">
												<span className="bg-lime text-lime-fg avatar avatar-square">
													<IconBolt />
												</span>
											</div>
											<div className="col">
												<div className="font-weight-medium">
													<T id="proxy-hosts.count" data={{ count: hostReport?.proxy }} />
												</div>
											</div>
										</div>
									</div>
								</a>
							</div>
						</HasPermission>
						<HasPermission section={REDIRECTION_HOSTS} permission={VIEW} hideError>
							<div className="col-sm-6 col-lg-4">
								<a
									href="/nginx/redirection-hosts"
									className="card card-sm card-link card-link-pop"
									onClick={(e) => {
										e.preventDefault();
										void navigate("/nginx/redirection-hosts");
									}}
								>
									<div className="card-body">
										<div className="row align-items-center">
											<div className="col-auto">
												<span className="bg-yellow text-yellow-fg avatar avatar-square">
													<IconArrowsCross />
												</span>
											</div>
											<div className="col">
												<T
													id="redirection-hosts.count"
													data={{ count: hostReport?.redirection }}
												/>
											</div>
										</div>
									</div>
								</a>
							</div>
						</HasPermission>
						<HasPermission section={DEAD_HOSTS} permission={VIEW} hideError>
							<div className="col-sm-6 col-lg-4">
								<a
									href="/nginx/dead-hosts"
									className="card card-sm card-link card-link-pop"
									onClick={(e) => {
										e.preventDefault();
										void navigate("/nginx/dead-hosts");
									}}
								>
									<div className="card-body">
										<div className="row align-items-center">
											<div className="col-auto">
												<span className="bg-red text-red-fg avatar avatar-square">
													<IconBoltOff />
												</span>
											</div>
											<div className="col">
												<T id="dead-hosts.count" data={{ count: hostReport?.dead }} />
											</div>
										</div>
									</div>
								</a>
							</div>
						</HasPermission>
						<HasPermission section={STREAMS} permission={VIEW} hideError>
							<div className="col-sm-6 col-lg-4">
								<a
									href="/nginx/streams"
									className="card card-sm card-link card-link-pop"
									onClick={(e) => {
										e.preventDefault();
										void navigate("/nginx/streams");
									}}
								>
									<div className="card-body">
										<div className="row align-items-center">
											<div className="col-auto">
												<span className="bg-blue text-blue-fg avatar avatar-square">
													<IconDisc />
												</span>
											</div>
											<div className="col">
												<T id="streams.count" data={{ count: hostReport?.stream }} />
											</div>
										</div>
									</div>
								</a>
							</div>
						</HasPermission>
						<HasPermission section={ACCESS_LISTS} permission={VIEW} hideError>
							<div className="col-sm-6 col-lg-4">
								<a
									href="/nginx/access-lists"
									className="card card-sm card-link card-link-pop"
									onClick={(e) => {
										e.preventDefault();
										void navigate("/nginx/access-lists");
									}}
								>
									<div className="card-body">
										<div className="row align-items-center">
											<div className="col-auto">
												<span className="bg-cyan text-cyan-fg avatar avatar-square">
													<IconLock />
												</span>
											</div>
											<div className="col">
												<T id="access-lists.count" data={{ count: hostReport?.accessList }} />
											</div>
										</div>
									</div>
								</a>
							</div>
						</HasPermission>
						<HasPermission section={CERTIFICATES} permission={VIEW} hideError>
							<div className="col-sm-6 col-lg-4">
								<a
									href="/nginx/certificates"
									className="card card-sm card-link card-link-pop"
									onClick={(e) => {
										e.preventDefault();
										void navigate("/nginx/certificates");
									}}
								>
									<div className="card-body">
										<div className="row align-items-center">
											<div className="col-auto">
												<span className="bg-pink text-pink-fg avatar avatar-square">
													<IconShield />
												</span>
											</div>
											<div className="col">
												<T id="certificates.count" data={{ count: hostReport?.certificate }} />
											</div>
										</div>
									</div>
								</a>
							</div>
						</HasPermission>
					</div>
				</div>
			</div>
		</div>
	);
};

export default Dashboard;
