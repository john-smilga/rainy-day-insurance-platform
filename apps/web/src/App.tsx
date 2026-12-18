import { CloudIcon, HomeIcon } from "@heroicons/react/20/solid";
import { useEffect, useState } from "react";
import { Badge } from "./components/badge";
import { DescriptionDetails, DescriptionList, DescriptionTerm } from "./components/description-list";
import { Heading, Subheading } from "./components/heading";
import { Navbar } from "./components/navbar";
import { Sidebar, SidebarBody, SidebarHeader, SidebarItem, SidebarLabel, SidebarSection } from "./components/sidebar";
import { SidebarLayout } from "./components/sidebar-layout";

type ApiState = "checking" | "up" | "down";

const badgeColor = { checking: "zinc", up: "lime", down: "red" } as const;

export function App() {
  const [api, setApi] = useState<ApiState>("checking");

  useEffect(() => {
    const controller = new AbortController();
    fetch("/health", { signal: controller.signal })
      .then((res) => setApi(res.ok ? "up" : "down"))
      .catch(() => {
        if (!controller.signal.aborted) setApi("down");
      });
    return () => controller.abort();
  }, []);

  return (
    <SidebarLayout
      navbar={<Navbar />}
      sidebar={
        <Sidebar>
          <SidebarHeader>
            <SidebarItem href="/">
              <CloudIcon />
              <SidebarLabel>Rainy Day</SidebarLabel>
            </SidebarItem>
          </SidebarHeader>
          <SidebarBody>
            <SidebarSection>
              <SidebarItem href="/" current>
                <HomeIcon />
                <SidebarLabel>Home</SidebarLabel>
              </SidebarItem>
            </SidebarSection>
          </SidebarBody>
        </Sidebar>
      }
    >
      <Heading>Rainy Day Insurance Platform</Heading>
      <Subheading className="mt-8">System status</Subheading>
      <DescriptionList className="mt-2">
        <DescriptionTerm>API</DescriptionTerm>
        <DescriptionDetails>
          <Badge color={badgeColor[api]}>{api}</Badge>
        </DescriptionDetails>
      </DescriptionList>
    </SidebarLayout>
  );
}
